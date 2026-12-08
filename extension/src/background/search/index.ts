/**
 * index.ts — Aggregator Search Engine Router.
 * Coordinates multi-board job searching inside the browser extension.
 */

import type { AggregatorSearchProvider, RawAggregatorJob, SearchCriteria } from './types.ts';
import { linkedinSearchProvider } from './linkedin.ts';
import { indeedSearchProvider } from './indeed.ts';
import { glassdoorSearchProvider } from './glassdoor.ts';
import { ziprecruiterSearchProvider } from './ziprecruiter.ts';
import { googleSearchProvider } from './google.ts';
import { naukriSearchProvider } from './naukri.ts';
import { adzunaSearchProvider } from './adzuna.ts';
import { hiringcafeSearchProvider } from './hiringcafe.ts';

import { normalizeJob, withFingerprint } from '../normalize.js';
import { fingerprintText } from '../fingerprint.js';
import { dedupJobs, createSessionCache } from '../dedup.js';
import { buildLocationFilter } from '../filters/location-filter.js';

export const searchProviderMap: Record<string, AggregatorSearchProvider> = {
  linkedin: linkedinSearchProvider,
  indeed: indeedSearchProvider,
  glassdoor: glassdoorSearchProvider,
  ziprecruiter: ziprecruiterSearchProvider,
  google: googleSearchProvider,
  naukri: naukriSearchProvider,
  adzuna: adzunaSearchProvider,
  hiringcafe: hiringcafeSearchProvider,
};

export interface RunSearchPipelineOptions {
  getConfig?: () => Promise<any>;
  sendJobs?: (args: { jobs: any[] }) => Promise<any>;
  searchTerms?: string[];
  enabledBoards?: string[];
  location?: string;
  resultsWantedPerTerm?: number;
  fetchFn?: typeof fetch;
  cache?: any;
  fingerprint?: typeof fingerprintText;
  onProgress?: (progress: {
    currentTerm: string;
    termIndex: number;
    totalTerms: number;
    foundSoFar: number;
  }) => Promise<void> | void;
  logger?: {
    info?: (msg: string) => void;
    warn?: (msg: string) => void;
    error?: (msg: string) => void;
  };
}

export interface DroppedJobSample {
  title: string;
  company: string;
  location: string;
  source: string;
  url: string;
  dropReason: string;
}

export interface SearchPipelineResult {
  ok: boolean;
  termsSearched: string[];
  boardsSearched: string[];
  totalFound: number;
  afterLocationFilter: number;
  afterNormalize: number;
  afterExtensionDedup: number;
  newIngested: number;
  serverDeduped: number;
  droppedDedup: number;
  sampleDropped: DroppedJobSample[];
  errors: string[];
}

export async function runSearchPipeline({
  getConfig,
  sendJobs,
  searchTerms,
  enabledBoards,
  location,
  resultsWantedPerTerm,
  fetchFn = globalThis.fetch,
  cache = null,
  fingerprint = fingerprintText,
  onProgress,
  logger = console,
}: RunSearchPipelineOptions = {}): Promise<SearchPipelineResult> {
  const config = getConfig ? await getConfig() : {};

  // Resolve search terms (from explicit parameter or positive title filters from master resume)
  let terms = searchTerms;
  if (!terms || terms.length === 0) {
    terms = config?.titleFilter?.positive || [];
  }
  if (!Array.isArray(terms) || terms.length === 0) {
    return {
      ok: false,
      termsSearched: [],
      boardsSearched: [],
      totalFound: 0,
      afterLocationFilter: 0,
      afterNormalize: 0,
      afterExtensionDedup: 0,
      newIngested: 0,
      serverDeduped: 0,
      droppedDedup: 0,
      sampleDropped: [],
      errors: [
        'No search terms configured. Please configure target job titles in settings or master resume.',
      ],
    };
  }

  // Resolve enabled search boards
  let boardIds = enabledBoards;
  if (!boardIds || boardIds.length === 0) {
    const configBoards = config?.searchBoards || {};
    const configuredKeys = Object.keys(configBoards);
    boardIds = configuredKeys.filter((k) => configBoards[k] === true);
    if (configuredKeys.length === 0) {
      // Default to the core boards only when nothing is configured in settings
      boardIds = ['linkedin', 'indeed', 'glassdoor', 'hiringcafe'];
    }
  }

  const activeProviders: AggregatorSearchProvider[] = [];
  for (const id of boardIds) {
    const provider = searchProviderMap[id];
    if (provider) {
      activeProviders.push(provider);
    }
  }

  if (activeProviders.length === 0) {
    return {
      ok: false,
      termsSearched: terms,
      boardsSearched: [],
      totalFound: 0,
      afterLocationFilter: 0,
      afterNormalize: 0,
      afterExtensionDedup: 0,
      newIngested: 0,
      serverDeduped: 0,
      droppedDedup: 0,
      sampleDropped: [],
      errors: ['No valid search providers enabled.'],
    };
  }

  const rawCap = resultsWantedPerTerm || config?.searchMaxResultsPerTerm || 25;
  // Defense in depth: server validates 1–200, but clamp legacy/foreign values here
  // so a stale config can't fan out into unbounded provider pagination.
  const resultsCap = Math.min(200, Math.max(1, Math.floor(rawCap) || 25));
  const targetLocation =
    location || (config?.locationFilter?.allow?.includes('remote') ? 'remote' : undefined);
  const isRemote = location
    ? /remote|anywhere|worldwide/i.test(location)
    : config?.locationFilter?.allow?.some((l: string) => /remote|anywhere|worldwide/i.test(l)) ||
      false;

  const rawPooled: RawAggregatorJob[] = [];
  const errors: string[] = [];

  // Execute search per term across enabled boards
  for (let termIndex = 0; termIndex < terms.length; termIndex++) {
    const term = terms[termIndex];
    if (onProgress) {
      try {
        await onProgress({
          currentTerm: term,
          termIndex,
          totalTerms: terms.length,
          foundSoFar: rawPooled.length,
        });
      } catch {
        // ignore progress update failure
      }
    }
    logger.info?.(
      `[aggregator-search] Searching for "${term}" across: ${activeProviders.map((p) => p.id).join(', ')}`
    );

    const criteria: SearchCriteria = {
      searchTerm: term,
      location: targetLocation,
      isRemote,
      resultsWanted: resultsCap,
      adzunaAppId: config?.adzunaAppId,
      adzunaAppKey: config?.adzunaAppKey,
      adzunaCountry: config?.adzunaCountry,
    };

    await Promise.all(
      activeProviders.map(async (provider) => {
        try {
          const jobs = await provider.search(criteria, { fetchFn, logger });
          if (Array.isArray(jobs)) {
            rawPooled.push(...jobs);
          }
        } catch (err: any) {
          const errMsg = `[${provider.id}] search failed for "${term}": ${err?.message || err}`;
          logger.warn?.(errMsg);
          errors.push(errMsg);
        }
      })
    );
  }

  const boardsSearched = activeProviders.map((p) => p.id);
  const totalFound = rawPooled.length;
  if (totalFound === 0) {
    return {
      ok: true,
      termsSearched: terms,
      boardsSearched,
      totalFound: 0,
      afterLocationFilter: 0,
      afterNormalize: 0,
      afterExtensionDedup: 0,
      newIngested: 0,
      serverDeduped: 0,
      droppedDedup: 0,
      sampleDropped: [],
      errors,
    };
  }

  const sampleDropped: DroppedJobSample[] = [];
  const pushSample = (job: RawAggregatorJob | Record<string, unknown>, dropReason: string) => {
    if (sampleDropped.length >= 50) return;
    sampleDropped.push({
      title: typeof job.title === 'string' ? job.title.slice(0, 200) : '',
      company: typeof job.company === 'string' ? job.company.slice(0, 120) : '',
      location: typeof job.location === 'string' ? job.location.slice(0, 120) : '',
      source: typeof job.source === 'string' ? job.source.slice(0, 60) : '',
      url: typeof job.url === 'string' ? job.url.slice(0, 500) : '',
      dropReason,
    });
  };

  // Location filter check
  const matchLocation = buildLocationFilter(config?.locationFilter);
  const locationFiltered: RawAggregatorJob[] = [];
  for (const job of rawPooled) {
    if (matchLocation(job)) {
      locationFiltered.push(job);
    } else {
      pushSample(job, 'location_filtered');
    }
  }

  // Normalize jobs to Phase 01 canonical shape
  const normalized = [];
  for (const raw of locationFiltered) {
    try {
      normalized.push(normalizeJob(raw, raw.source));
    } catch (err: any) {
      pushSample(raw, 'malformed');
      logger.warn?.(`[aggregator-search] skipped malformed job: ${err?.message || err}`);
    }
  }

  // Compute fingerprints
  const withFps = await Promise.all(normalized.map((job) => withFingerprint(job, fingerprint)));

  // Deduplication
  const dedupCache = cache || createSessionCache();
  const survivors = await dedupJobs(withFps, dedupCache);
  const droppedDedup = withFps.length - survivors.length;
  if (survivors.length < withFps.length) {
    const survivorSet = new Set(survivors);
    for (const job of withFps) {
      if (!survivorSet.has(job)) {
        pushSample(job, 'extension_dedup');
      }
    }
  }

  let newIngested = 0;
  let serverDeduped = 0;
  let ingestionFailed = false;
  if (survivors.length > 0 && sendJobs) {
    try {
      const ingestRes = await sendJobs({ jobs: survivors });
      if (ingestRes && typeof ingestRes.ingested === 'number') {
        newIngested = ingestRes.ingested;
        serverDeduped = Number(ingestRes.deduped ?? Math.max(0, survivors.length - newIngested));
      } else {
        newIngested = survivors.length;
      }
    } catch (err: any) {
      ingestionFailed = true;
      errors.push(`Failed to ingest jobs to server: ${err?.message || err}`);
    }
  }

  return {
    ok: !ingestionFailed && (errors.length === 0 || newIngested > 0 || serverDeduped > 0),
    termsSearched: terms,
    boardsSearched,
    totalFound,
    afterLocationFilter: locationFiltered.length,
    afterNormalize: normalized.length,
    afterExtensionDedup: survivors.length,
    newIngested,
    serverDeduped,
    droppedDedup,
    sampleDropped,
    errors,
  };
}
