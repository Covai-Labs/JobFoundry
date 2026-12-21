import { Job, FitNotes } from '../../types/job';
import { ACTIONABLE_FILTER, isActionableStatus } from '../../lib/jobStages';

export const INGESTED_DAY_PRESETS = [1, 3, 7, 14, 30] as const;

export function parseIngestedDaysParam(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const num = Number(raw);
  return INGESTED_DAY_PRESETS.includes(num as (typeof INGESTED_DAY_PRESETS)[number])
    ? num
    : undefined;
}

export interface FilterCriteria {
  search?: string;
  status?: string;
  source?: string;
  minScore?: number;
  maxScore?: number;
  ingestedWithinDays?: number;
}

export type ScoreCategory = 'high' | 'medium' | 'low' | 'unscored';

export function getScoreCategory(score: number | null | undefined, threshold = 75): ScoreCategory {
  if (score === null || score === undefined) return 'unscored';
  if (score >= threshold) return 'high';
  if (score >= 50) return 'medium';
  return 'low';
}

export function filterJobs(jobs: Job[], criteria: FilterCriteria): Job[] {
  return jobs.filter((job) => {
    // 1. Search filter
    if (criteria.search && criteria.search.trim()) {
      const term = criteria.search.toLowerCase();
      const matchTitle = job.title.toLowerCase().includes(term);
      const matchCompany = job.company.toLowerCase().includes(term);
      const matchDesc = job.description ? job.description.toLowerCase().includes(term) : false;
      const matchLoc = job.location ? job.location.toLowerCase().includes(term) : false;

      if (!matchTitle && !matchCompany && !matchDesc && !matchLoc) {
        return false;
      }
    }

    // 2. Status filter
    if (criteria.status && criteria.status !== 'all') {
      if (criteria.status === ACTIONABLE_FILTER) {
        // The feed's default: only jobs that still want something from the user.
        if (!isActionableStatus(job.status)) return false;
      } else if (job.status !== criteria.status) {
        return false;
      }
    }

    // 3. Source filter
    if (criteria.source && criteria.source !== 'all') {
      if (job.source !== criteria.source) return false;
    }

    // 4. Score range filters
    if (criteria.minScore !== undefined) {
      if (
        job.fit_score === null ||
        job.fit_score === undefined ||
        job.fit_score < criteria.minScore
      ) {
        return false;
      }
    }

    if (criteria.maxScore !== undefined) {
      if (
        job.fit_score !== null &&
        job.fit_score !== undefined &&
        job.fit_score > criteria.maxScore
      ) {
        return false;
      }
    }

    // 5. Ingested date filter
    if (criteria.ingestedWithinDays !== undefined && criteria.ingestedWithinDays > 0) {
      const cutoff = Date.now() - criteria.ingestedWithinDays * 86_400_000;
      if (!job.created_at || job.created_at < cutoff) {
        return false;
      }
    }

    return true;
  });
}

export function parseFitNotes(raw?: string | null): FitNotes {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const reasoningValid = parsed.reasoning === undefined || typeof parsed.reasoning === 'string';
      const errorValid = parsed.error === undefined || typeof parsed.error === 'string';
      const matchingValid =
        parsed.matching_skills === undefined || Array.isArray(parsed.matching_skills);
      const missingValid =
        parsed.missing_skills === undefined || Array.isArray(parsed.missing_skills);

      if (reasoningValid && errorValid && matchingValid && missingValid) {
        return parsed as FitNotes;
      }
    }
    return { reasoning: raw };
  } catch {
    return { reasoning: raw };
  }
}

export interface RepostStatus {
  isRepost?: boolean;
  count?: number;
  daysSpan?: number;
  confidence?: 'high' | 'medium' | 'none';
  reason?: string;
}

export function parseRepostStatus(raw?: string | null): RepostStatus {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as RepostStatus;
    }
    return { reason: raw };
  } catch {
    return { reason: raw };
  }
}
