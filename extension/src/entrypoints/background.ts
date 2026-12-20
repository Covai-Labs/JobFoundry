import { defineBackground } from 'wxt/utils/define-background';
import { onMessage, sendMessage } from '../shared/messaging.ts';
import {
  getConfig,
  setConfig,
  syncConfigFromServer,
  enqueueOfflineJobs,
  flushOfflineJobs,
} from '../shared/config.ts';
import { setScanState, getScanState, resetScanState } from '../shared/scan-state.ts';
import type { Config, TitleFilterConfig } from '../shared/config.ts';
import { runScanPipeline } from '../background/scan.js';
import { runSearchPipeline } from '../background/search/index.ts';
import { sendJobs, reportSearchRun } from '../shared/ingest-client.js';
import { checkLiveness } from '../background/liveness/index.js';
import { normalizeJob, withFingerprint } from '../background/normalize.js';
import { fingerprintText } from '../background/fingerprint.js';
import { dedupJobs, createSessionCache } from '../background/dedup.js';
import { makeHttpCtx } from '../background/vendored/providers/_http.mjs';
import { extractKeywordsFromResume } from '../background/filters/resume-keywords.js';
import { createRelayRunner } from '../background/relay.js';
import { isSupportedIndeedHost } from '../shared/supported-domains.js';

export const SCAN_ALARM_NAME = 'jobfoundry-periodic-scan';

export async function processDiscoveredJobs({
  rawJobs,
  cache = null,
  now = Date.now,
}: {
  rawJobs: any[];
  cache?: any;
  now?: () => number;
}) {
  if (!Array.isArray(rawJobs) || rawJobs.length === 0) {
    return { ok: true, ingested: 0 };
  }
  const config = await getConfig();
  if (!config.serverUrl || !config.apiKey) {
    return { ok: false, error: 'extension not configured with serverUrl and apiKey' };
  }

  const httpCtx = makeHttpCtx();
  const dedupCache = cache ?? createSessionCache();
  const survivors: any[] = [];

  for (const raw of rawJobs) {
    try {
      const livenessResult = await checkLiveness(raw, httpCtx);
      if (livenessResult === 'expired') continue;
      const normalized = normalizeJob(raw, raw.source || 'content-script');
      const withFp = await withFingerprint(normalized, fingerprintText);
      survivors.push(withFp);
    } catch {
      // ignore malformed entries
    }
  }

  const deduped = await dedupJobs(survivors, dedupCache, { now: now() });
  if (deduped.length > 0) {
    try {
      await sendJobs({
        serverUrl: config.serverUrl,
        apiKey: config.apiKey,
        jobs: deduped,
      });
      return { ok: true, ingested: deduped.length, queued: 0 };
    } catch (sendErr) {
      await enqueueOfflineJobs(deduped);
      console.warn('Network issue during job ingest; queued offline for retry:', sendErr);
      return { ok: true, ingested: 0, queued: deduped.length };
    }
  }

  return { ok: true, ingested: 0, queued: 0 };
}

export default defineBackground(() => {
  const api = globalThis.browser ?? globalThis.chrome;

  // Start Companion Task Relay runner
  try {
    const relayRunner = createRelayRunner({ getConfig });
    relayRunner.start();
  } catch {
    // ignore in environments without fetch/storage
  }

  // Reconcile interrupted operations on startup
  void getScanState()
    .then(async (state) => {
      if (state.inProgress) {
        await resetScanState();
      }
    })
    .catch(() => {});

  const syncAlarms = async () => {
    try {
      const config = await getConfig();
      if (config.serverUrl && config.apiKey) {
        await syncConfigFromServer(config.serverUrl, config.apiKey).catch(() => {});
      }
      await api.alarms?.create(SCAN_ALARM_NAME, {
        periodInMinutes: Math.max(1, config.scanIntervalHours * 60),
      });
    } catch {
      // ignore in environments without alarms
    }
  };

  const syncSidePanelBehavior = async () => {
    try {
      if (api?.sidePanel?.setPanelBehavior) {
        await api.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
      }
    } catch {
      // ignore if sidePanel.setPanelBehavior is unavailable
    }
  };

  void syncSidePanelBehavior();

  if (api?.runtime?.onStartup?.addListener) {
    api.runtime.onStartup.addListener(() => {
      void syncSidePanelBehavior();
    });
  }

  if (api?.runtime?.onInstalled?.addListener) {
    api.runtime.onInstalled.addListener(() => {
      void syncSidePanelBehavior();
      void syncAlarms();
    });
  }

  api.alarms?.onAlarm?.addListener(async (alarm: any) => {
    if (typeof alarm?.name === 'string' && alarm.name.startsWith('follow-up:')) {
      const jobId = alarm.name.slice('follow-up:'.length);
      if (jobId) {
        try {
          const data = (await api.storage?.local?.get('jobfoundry-due-followups')) || {};
          const existing: string[] = Array.isArray(data['jobfoundry-due-followups'])
            ? data['jobfoundry-due-followups']
            : [];
          if (!existing.includes(jobId)) {
            const next = [...existing, jobId];
            await api.storage?.local?.set({ 'jobfoundry-due-followups': next });
            await api.action?.setBadgeText?.({ text: String(next.length) });
          }
        } catch {
          // Ignore storage/badge errors in headless environments
        }
      }
      return;
    }
    if (alarm.name === SCAN_ALARM_NAME) {
      const startedAt = Date.now();
      try {
        const config = await getConfig();
        if (config.serverUrl && config.apiKey) {
          await syncConfigFromServer(config.serverUrl, config.apiKey).catch(() => {});
          await flushOfflineJobs(sendJobs, { getConfig }).catch(() => {});
        }
        let scanSummary: any = null;
        const jobs = await runScanPipeline({
          getConfig,
          onSummary: (summary: any) => {
            scanSummary = summary;
          },
          sendJobs: async (args) => {
            try {
              return await sendJobs(args);
            } catch (err) {
              if (args.jobs?.length) {
                await enqueueOfflineJobs(args.jobs);
              }
              throw err;
            }
          },
        });
        const scannedCount = Array.isArray(jobs) ? jobs.length : 0;
        void reportSearchRun({
          run: {
            runType: 'scan',
            triggerSource: 'scheduled',
            durationMs: Date.now() - startedAt,
            portalsSearched: scanSummary?.portalsScanned ?? [],
            totalFound: scanSummary?.totalFetched ?? scannedCount,
            afterLocationFilter: scanSummary?.passedFilters ?? scannedCount,
            afterNormalize: scanSummary?.afterLiveness ?? scannedCount,
            afterExtensionDedup: scanSummary?.dedupedCount ?? scannedCount,
            serverIngested: scanSummary?.serverIngested ?? scannedCount,
            serverDeduped: scanSummary?.serverDeduped ?? 0,
            errors: scanSummary?.errors ?? [],
            responsePayload: scanSummary ?? { scanned: scannedCount },
          },
          getConfig,
        });
      } catch (err: any) {
        console.error('Periodic scan error:', err);
        void reportSearchRun({
          run: {
            runType: 'scan',
            triggerSource: 'scheduled',
            durationMs: Date.now() - startedAt,
            errors: [err?.message ?? String(err)],
            responsePayload: { ok: false, error: err?.message ?? String(err) },
          },
          getConfig,
        });
      }
    }
  });

  const getActiveTab = async () => {
    const focusedTabs = await (api.tabs?.query({ active: true, lastFocusedWindow: true }) ?? []);
    if (focusedTabs?.[0]?.id) return focusedTabs[0];
    const currentTabs = await (api.tabs?.query({ active: true, currentWindow: true }) ?? []);
    return currentTabs?.[0];
  };

  const showTabToast = async (
    message: string,
    type: 'info' | 'success' | 'error' = 'success',
    tabId?: number
  ) => {
    try {
      if (!api.scripting?.executeScript) return;
      const targetTab =
        tabId !== undefined
          ? await api.tabs?.get(tabId).catch(() => undefined)
          : await getActiveTab();
      const resolvedTabId = tabId ?? targetTab?.id;
      const tabUrl = targetTab?.url;
      if (resolvedTabId === undefined) return;
      if (typeof tabUrl === 'string' && !/^https?:\/\//i.test(tabUrl)) return;

      await api.scripting.executeScript({
        target: { tabId: resolvedTabId },
        args: [message, type],
        func: (msg: string, toastType: string) => {
          if (typeof document === 'undefined') return;
          if (typeof window !== 'undefined' && window.self !== window.top) return;
          const root = document.body || document.documentElement;
          if (!root) return;

          const existing = document.getElementById('jobfoundry-toast');
          if (existing) existing.remove();

          const toast = document.createElement('div');
          toast.id = 'jobfoundry-toast';
          toast.textContent = msg;
          Object.assign(toast.style, {
            position: 'fixed',
            top: '20px',
            right: '20px',
            zIndex: '2147483647',
            padding: '10px 16px',
            backgroundColor: toastType === 'error' ? '#ef4444' : '#0f172a',
            color: '#ffffff',
            fontSize: '13px',
            fontWeight: '500',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
            borderRadius: '8px',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.25), 0 0 0 1px rgba(255, 255, 255, 0.1)',
            backdropFilter: 'blur(8px)',
            opacity: '0',
            transform: 'translateY(-8px)',
            transition: 'opacity 0.2s ease, transform 0.2s ease',
            pointerEvents: 'none',
          });

          root.appendChild(toast);
          if (typeof requestAnimationFrame !== 'undefined') {
            requestAnimationFrame(() => {
              toast.style.opacity = '1';
              toast.style.transform = 'translateY(0)';
            });
          } else {
            toast.style.opacity = '1';
            toast.style.transform = 'translateY(0)';
          }

          setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(-8px)';
            setTimeout(() => {
              if (toast.parentNode) toast.remove();
            }, 250);
          }, 2800);
        },
      });
    } catch {
      // Ignore toast injection failures on restricted pages or closed tabs
    }
  };

  api.commands?.onCommand?.addListener(async (command: string) => {
    try {
      const tab = await getActiveTab();
      const tabId = tab?.id;
      const windowId = tab?.windowId;

      if (command === 'open-side-panel') {
        if (api?.sidePanel?.open && windowId !== undefined) {
          await api.sidePanel.open({ windowId, tabId });
        } else if (api?.sidebarAction?.open) {
          await api.sidebarAction.open();
        }
        return;
      }

      if (command === 'capture-active-tab') {
        void showTabToast('🎯 Capturing job from current page...', 'info', tabId);
        const res: any = await executeCaptureActiveTab(tabId);
        if (res?.ok) {
          const title = res.job?.title ? `: ${res.job.title}` : '';
          await showTabToast(`✓ Captured job${title}`, 'success', tabId);
        } else {
          await showTabToast(
            `⚠️ Capture failed: ${res?.error || 'No job detected'}`,
            'error',
            tabId
          );
        }
        return;
      }

      if (command === 'search-boards-now') {
        void showTabToast('🔍 Searching job boards...', 'info', tabId);
        const res: any = await executeSearchBoardsNow('shortcut');
        if (res?.ok) {
          await showTabToast(
            `✓ Search complete: ${res.newIngested ?? 0} new job(s) ingested`,
            'success',
            tabId
          );
        } else {
          await showTabToast(
            `⚠️ ${res?.errors?.[0] || res?.error || 'Search failed'}`,
            'error',
            tabId
          );
        }
        return;
      }

      if (command === 'scan-now') {
        void showTabToast('🚀 Scanning portals...', 'info', tabId);
        const res: any = await executeScanNow('shortcut');
        if (res?.ok) {
          await showTabToast(
            `✓ Scan complete: ${res.scanned ?? 0} job(s) queued`,
            'success',
            tabId
          );
        } else {
          await showTabToast(`⚠️ ${res?.error || 'Scan failed'}`, 'error', tabId);
        }
      }
    } catch {
      // ignore command errors
    }
  });

  // Protocol Message Handlers
  onMessage('popup:autoConnect', async () => {
    try {
      if (!api.scripting?.executeScript) {
        return { ok: false, error: 'Browser scripting permission not available.' };
      }

      // Query tabs to find open JobFoundry dashboard instances
      const allTabs: any[] = (await api.tabs?.query({})) || [];
      const activeTabs: any[] =
        (await api.tabs?.query({ active: true, currentWindow: true })) || [];
      const activeTab = activeTabs[0];

      // Helper: only web URLs (never extension or browser system URLs)
      const isWebUrl = (url?: string) =>
        typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));

      const isLikelyJobFoundry = (t: any) => {
        const title = (t.title || '').toLowerCase();
        try {
          const parsed = new URL(t.url || '');
          const hostname = parsed.hostname.toLowerCase();
          const port = parsed.port;
          if (port === '5173' || port === '8080') return true;
          if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
          if (
            hostname === 'jobfoundry' ||
            hostname.endsWith('.jobfoundry') ||
            hostname.includes('jobfoundry')
          )
            return true;
          if (hostname === 'covai.org' || hostname.endsWith('.covai.org')) return true;
        } catch {}
        return title.includes('jobfoundry');
      };

      // Ordered candidates:
      // 1. Active tab (if it is a web tab and matches JobFoundry)
      // 2. Any tab matching likely JobFoundry URLs or titles
      // 3. Active tab (if it is a web tab)
      const candidates: any[] = [];
      if (activeTab?.id && isWebUrl(activeTab.url) && isLikelyJobFoundry(activeTab)) {
        candidates.push(activeTab);
      }
      for (const t of allTabs) {
        if (
          t.id &&
          isWebUrl(t.url) &&
          isLikelyJobFoundry(t) &&
          !candidates.some((c) => c.id === t.id)
        ) {
          candidates.push(t);
        }
      }
      if (
        activeTab?.id &&
        isWebUrl(activeTab.url) &&
        !candidates.some((c) => c.id === activeTab.id)
      ) {
        candidates.push(activeTab);
      }

      if (candidates.length === 0) {
        return {
          ok: false,
          code: 'NO_DASHBOARD_TAB',
          error:
            'No open JobFoundry dashboard tab found. Please open your dashboard (e.g. http://localhost:8080) in a tab first, or configure your Server URL and API Key manually.',
        };
      }

      let extracted: any = null;
      let extractedTabOrigin = '';
      let lastError: string = '';

      for (const targetTab of candidates) {
        try {
          // The settings UI and API live wherever the dashboard itself is
          // served (vite :5173 in dev, :8080 in docker/desktop builds, or a
          // custom domain) — derive it from the tab instead of assuming 8080.
          let tabOrigin = '';
          try {
            tabOrigin = new URL(targetTab.url).origin;
          } catch {
            tabOrigin = '';
          }
          const results = await api.scripting.executeScript({
            target: { tabId: targetTab.id },
            args: [tabOrigin],
            func: (dashboardOrigin: string) => {
              // SECURITY GUARANTEE:
              // Strictly verify this page is genuinely a JobFoundry web application instance
              // before reading any session or credentials from localStorage.
              const metaApp = document
                .querySelector('meta[name="jobfoundry-app"]')
                ?.getAttribute('content');
              const metaAppName = document
                .querySelector('meta[name="application-name"]')
                ?.getAttribute('content');
              const rootEl = document.querySelector('#root[data-jobfoundry-app="true"]');
              const isJobFoundry = metaApp === 'true' || metaAppName === 'JobFoundry' || !!rootEl;

              if (!isJobFoundry) {
                return {
                  ok: false,
                  code: 'NOT_JOBFOUNDRY',
                  error: 'Tab is not a JobFoundry dashboard.',
                };
              }

              try {
                const userRaw = localStorage.getItem('jf_auth_user');
                const token = localStorage.getItem('jf_auth_token');
                // NOTE: the dashboard persists under 'jobfoundry_settings'
                // (see server/web/src/lib/auth.ts). 'jf_settings' was never
                // written by the app and is intentionally not read.
                const settingsRaw = localStorage.getItem('jobfoundry_settings');

                const user = userRaw ? JSON.parse(userRaw) : null;
                const settings = settingsRaw ? JSON.parse(settingsRaw) : null;

                const apiKey = user?.apiKey || (token ? token : null);
                // An explicitly configured apiUrl wins for API traffic
                // (split frontend/API deployments). Anything not http(s)
                // is ignored; otherwise the dashboard tab's own origin
                // (same-origin default), then the packaged default.
                const explicitApiUrl =
                  typeof settings?.apiUrl === 'string' &&
                  /^https?:\/\//i.test(settings.apiUrl.trim())
                    ? settings.apiUrl.trim()
                    : '';
                const serverUrl = explicitApiUrl || dashboardOrigin || 'http://localhost:8080';

                if (!apiKey) {
                  return {
                    ok: false,
                    code: 'NOT_LOGGED_IN',
                    error:
                      'Found JobFoundry dashboard, but you are not logged in yet. Please log in to your dashboard first.',
                  };
                }

                return {
                  ok: true,
                  serverUrl,
                  apiKey,
                  email: user?.email || 'Logged In User',
                  name: user?.name || '',
                };
              } catch (err: any) {
                return {
                  ok: false,
                  code: 'STORAGE_ERROR',
                  error: `Failed to read JobFoundry session: ${err?.message || err}`,
                };
              }
            },
          });

          const res = results?.[0]?.result;
          if (res?.ok) {
            extracted = res;
            extractedTabOrigin = tabOrigin;
            break;
          } else if (res?.error && res.code !== 'NOT_JOBFOUNDRY') {
            lastError = res.error;
          }
        } catch (err: any) {
          lastError = err?.message ?? String(err);
        }
      }

      if (!extracted) {
        return {
          ok: false,
          error:
            lastError ||
            'Found candidate tab(s), but none had an active JobFoundry session. Please log in to your dashboard first.',
        };
      }

      // Authenticate the origin BEFORE persisting anything: page content
      // (including the dashboard checks above) is attacker-controlled, so a
      // spoofed tab must never receive stored credentials or queued jobs.
      // Only an origin that accepts the extracted API key is trusted.
      try {
        const cleanVerifyUrl = String(extracted.serverUrl).replace(/\/+$/, '');
        const meRes = await fetch(`${cleanVerifyUrl}/api/v1/auth/me`, {
          headers: {
            Authorization: `Bearer ${extracted.apiKey}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(8000),
        });
        if (!meRes.ok) {
          return {
            ok: false,
            code: 'VERIFY_FAILED',
            error: `Dashboard at ${extracted.serverUrl} rejected the extracted credentials (HTTP ${meRes.status}).`,
          };
        }
      } catch (err: any) {
        return {
          ok: false,
          code: 'VERIFY_FAILED',
          error: `Could not verify dashboard at ${extracted.serverUrl}: ${err?.message ?? err}`,
        };
      }

      // Persist to extension sync config
      const patch: {
        serverUrl: string;
        apiKey: string;
        userEmail: string | null;
        dashboardUrl: string | null;
        titleFilter?: TitleFilterConfig;
      } = {
        serverUrl: extracted.serverUrl,
        apiKey: extracted.apiKey,
        userEmail: extracted.email || null,
        // UI routes (settings, dashboard links) open here; API traffic
        // uses serverUrl. Falls back to serverUrl wherever unread.
        dashboardUrl: extractedTabOrigin || null,
      };

      // Fetch active resume to populate positive keywords if user hasn't set any yet
      try {
        const curConfig = await getConfig();
        const res = await fetch(`${extracted.serverUrl}/api/v1/resumes/active`, {
          headers: { Authorization: `Bearer ${extracted.apiKey}` },
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.resume?.resume) {
            const extractedTitles = extractKeywordsFromResume(data.resume.resume);
            if (
              extractedTitles.length > 0 &&
              (!curConfig.titleFilter?.positive || curConfig.titleFilter.positive.length === 0)
            ) {
              patch.titleFilter = {
                ...curConfig.titleFilter,
                positive: extractedTitles,
              };
            }
          }
        }
      } catch {
        // Ignore resume keyword fetch failure
      }

      await setConfig(patch);
      if (extracted.serverUrl && extracted.apiKey) {
        await syncConfigFromServer(extracted.serverUrl, extracted.apiKey).catch(() => {});
        await flushOfflineJobs(sendJobs, { getConfig }).catch(() => {});
      }

      const currentScanState = await getScanState();
      if (
        !currentScanState.inProgress &&
        (currentScanState.errors?.length || currentScanState.statusMessage !== 'Ready')
      ) {
        await resetScanState();
      }

      return {
        ok: true,
        serverUrl: extracted.serverUrl,
        apiKey: extracted.apiKey,
        email: extracted.email,
        name: extracted.name,
      };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  });

  const prepareOperation = async (type: 'discover' | 'scan' | 'search', statusMessage: string) => {
    const currentScanState = await getScanState();
    if (currentScanState.inProgress) {
      return { ok: false as const, error: 'A search or scan is already in progress' };
    }

    const config = await getConfig();
    if (config.serverUrl && config.apiKey) {
      await syncConfigFromServer(config.serverUrl, config.apiKey).catch(() => {});
      await flushOfflineJobs(sendJobs, { getConfig }).catch(() => {});
    }

    await setScanState({
      inProgress: true,
      type,
      statusMessage,
      startedAt: Date.now(),
      totalFound: 0,
      newIngested: 0,
      errors: [],
    });

    return { ok: true as const, config };
  };

  const sendJobsWithOfflineFallback = async (args: { jobs: any[] }) => {
    try {
      return await sendJobs(args);
    } catch (err: any) {
      const toQueue = Array.isArray(err?.remainingJobs) ? err.remainingJobs : args.jobs;
      if (toQueue?.length) {
        await enqueueOfflineJobs(toQueue);
      }
      throw err;
    }
  };

  const executeScanNow = async (triggerSource: 'manual' | 'shortcut' = 'manual') => {
    const startedAt = Date.now();
    try {
      const prep = await prepareOperation('scan', 'Scanning portal feeds...');
      if (!prep.ok) return prep;

      let scanSummary: any = null;
      const jobs = await runScanPipeline({
        getConfig,
        sendJobs: sendJobsWithOfflineFallback,
        onSummary: (summary: any) => {
          scanSummary = summary;
        },
      });
      const scannedCount = Array.isArray(jobs) ? jobs.length : 0;
      const ingestedCount = scanSummary?.serverIngested ?? scannedCount;
      const errors = scanSummary?.errors ?? [];

      void reportSearchRun({
        run: {
          runType: 'scan',
          triggerSource,
          durationMs: Date.now() - startedAt,
          portalsSearched: scanSummary?.portalsScanned ?? [],
          totalFound: scanSummary?.totalFetched ?? scannedCount,
          afterLocationFilter: scanSummary?.passedFilters ?? scannedCount,
          afterNormalize: scanSummary?.afterLiveness ?? scannedCount,
          afterExtensionDedup: scanSummary?.dedupedCount ?? scannedCount,
          serverIngested: ingestedCount,
          serverDeduped: scanSummary?.serverDeduped ?? 0,
          errors,
          responsePayload: scanSummary ?? { scanned: scannedCount },
        },
        getConfig,
      });

      await setScanState({
        inProgress: false,
        type: 'scan',
        statusMessage: `✓ Scan complete: ${ingestedCount} new job(s) ingested (${scannedCount} matched)`,
        totalFound: scanSummary?.totalFetched ?? scannedCount,
        newIngested: ingestedCount,
        errors,
        completedAt: Date.now(),
      });
      return { ok: true, scanned: scannedCount, newIngested: ingestedCount, errors };
    } catch (err: any) {
      const msg = err?.message ?? String(err);
      void reportSearchRun({
        run: {
          runType: 'scan',
          triggerSource,
          durationMs: Date.now() - startedAt,
          errors: [msg],
          responsePayload: { ok: false, error: msg },
        },
        getConfig,
      });
      await setScanState({
        inProgress: false,
        type: 'scan',
        statusMessage: `Scan error: ${msg}`,
        errors: [msg],
        completedAt: Date.now(),
      });
      return { ok: false, error: msg };
    }
  };

  const executeSearchBoardsNow = async (triggerSource: 'manual' | 'shortcut' = 'manual') => {
    const startedAt = Date.now();
    try {
      const prep = await prepareOperation('search', 'Searching job boards...');
      if (!prep.ok) return prep;

      const result = await runSearchPipeline({
        getConfig,
        onProgress: async (p) => {
          await setScanState({
            inProgress: true,
            type: 'search',
            currentTerm: p.currentTerm,
            statusMessage: `Searching "${p.currentTerm}" (${p.termIndex + 1}/${p.totalTerms})...`,
            totalFound: p.foundSoFar,
          });
        },
        sendJobs: sendJobsWithOfflineFallback,
      });

      void reportSearchRun({
        run: {
          runType: 'search',
          triggerSource,
          durationMs: Date.now() - startedAt,
          termsSearched: result.termsSearched,
          boardsSearched: result.boardsSearched,
          totalFound: result.totalFound,
          afterLocationFilter: result.afterLocationFilter,
          afterNormalize: result.afterNormalize,
          afterExtensionDedup: result.afterExtensionDedup,
          serverIngested: result.newIngested,
          serverDeduped: result.serverDeduped,
          errors: result.errors,
          sampleDropped: result.sampleDropped,
          responsePayload: result,
        },
        getConfig,
      });

      await setScanState({
        inProgress: false,
        type: 'search',
        currentTerm: undefined,
        statusMessage: result.ok
          ? `✓ Search complete: ${result.newIngested ?? 0} new job(s) ingested (${result.totalFound ?? 0} found${result.serverDeduped ? `, ${result.serverDeduped} already in DB` : ''})`
          : `Search failed: ${result.errors?.[0] || 'No jobs found'}`,
        totalFound: result.totalFound,
        newIngested: result.newIngested,
        droppedDedup: result.droppedDedup,
        errors: result.errors,
        completedAt: Date.now(),
      });
      return result;
    } catch (err: any) {
      const msg = err?.message ?? String(err);
      void reportSearchRun({
        run: {
          runType: 'search',
          triggerSource,
          durationMs: Date.now() - startedAt,
          errors: [msg],
          responsePayload: { ok: false, error: msg },
        },
        getConfig,
      });
      await setScanState({
        inProgress: false,
        type: 'search',
        statusMessage: `Search error: ${msg}`,
        errors: [msg],
        completedAt: Date.now(),
      });
      return { ok: false, error: msg };
    }
  };

  const executeDiscoverNow = async (triggerSource: 'manual' | 'shortcut' = 'manual') => {
    const startedAt = Date.now();
    try {
      const prep = await prepareOperation(
        'discover',
        'Finding jobs across job boards & portals...'
      );
      if (!prep.ok) return prep;

      const latestConfig = await getConfig();
      const positiveTerms = latestConfig?.titleFilter?.positive || [];
      const hasSearchTerms = Array.isArray(positiveTerms) && positiveTerms.length > 0;
      const skippedSearchReason = hasSearchTerms
        ? null
        : 'No target role keywords configured — skipped job board search';

      let scanSummary: any = null;

      const searchPromise = hasSearchTerms
        ? runSearchPipeline({
            getConfig,
            onProgress: async (p) => {
              await setScanState({
                inProgress: true,
                type: 'discover',
                currentTerm: p.currentTerm,
                statusMessage: `Finding jobs: "${p.currentTerm}" (${p.termIndex + 1}/${p.totalTerms}) + scanning portals...`,
                totalFound: p.foundSoFar,
              });
            },
            sendJobs: sendJobsWithOfflineFallback,
          })
        : Promise.resolve(null);

      const scanPromise = runScanPipeline({
        getConfig,
        sendJobs: sendJobsWithOfflineFallback,
        onSummary: (summary: any) => {
          scanSummary = summary;
        },
      });

      const [searchSettled, scanSettled] = await Promise.allSettled([searchPromise, scanPromise]);

      const searchResult: any = searchSettled.status === 'fulfilled' ? searchSettled.value : null;
      const searchError =
        searchSettled.status === 'rejected'
          ? (searchSettled.reason?.message ?? String(searchSettled.reason))
          : null;

      const scanJobs = scanSettled.status === 'fulfilled' ? scanSettled.value : [];
      const scanError =
        scanSettled.status === 'rejected'
          ? (scanSettled.reason?.message ?? String(scanSettled.reason))
          : null;

      const boardIngested = searchResult?.newIngested ?? 0;
      const portalScannedCount = Array.isArray(scanJobs) ? scanJobs.length : 0;
      const portalIngested = scanSummary?.serverIngested ?? portalScannedCount;
      const totalIngested = boardIngested + portalIngested;

      const totalFound =
        (searchResult?.totalFound ?? 0) + (scanSummary?.totalFetched ?? portalScannedCount);
      const afterLocationFilter =
        (searchResult?.afterLocationFilter ?? 0) +
        (scanSummary?.passedFilters ?? portalScannedCount);
      const afterNormalize =
        (searchResult?.afterNormalize ?? 0) + (scanSummary?.afterLiveness ?? portalScannedCount);
      const afterExtensionDedup =
        (searchResult?.afterExtensionDedup ?? 0) +
        (scanSummary?.dedupedCount ?? portalScannedCount);
      const serverDeduped = (searchResult?.serverDeduped ?? 0) + (scanSummary?.serverDeduped ?? 0);

      const combinedErrors: string[] = [
        ...(skippedSearchReason ? [skippedSearchReason] : []),
        ...(searchError ? [`Board search: ${searchError}`] : []),
        ...(Array.isArray(searchResult?.errors) ? searchResult.errors : []),
        ...(scanError ? [`Portal scan: ${scanError}`] : []),
        ...(Array.isArray(scanSummary?.errors) ? scanSummary.errors : []),
      ];

      const boardsSearched = searchResult?.boardsSearched ?? [];
      const portalsSearched = scanSummary?.portalsScanned ?? [];

      void reportSearchRun({
        run: {
          runType: 'discover',
          triggerSource,
          durationMs: Date.now() - startedAt,
          termsSearched: searchResult?.termsSearched ?? [],
          boardsSearched,
          portalsSearched,
          totalFound,
          afterLocationFilter,
          afterNormalize,
          afterExtensionDedup,
          serverIngested: totalIngested,
          serverDeduped,
          errors: combinedErrors,
          sampleDropped: searchResult?.sampleDropped ?? [],
          responsePayload: {
            skippedSearchReason,
            search: searchResult ?? (searchError ? { ok: false, error: searchError } : null),
            scan:
              scanSummary ??
              (scanError ? { ok: false, error: scanError } : { scanned: portalScannedCount }),
          },
        },
        getConfig,
      });

      const boardAttempted = hasSearchTerms;
      const boardFailed =
        boardAttempted && (Boolean(searchError) || Boolean(searchResult && !searchResult.ok));
      const portalAttempted = portalsSearched.length > 0 || Boolean(scanError);
      const portalFailed =
        Boolean(scanError) ||
        (portalsSearched.length > 0 &&
          (scanSummary?.errors?.length ?? 0) >= portalsSearched.length &&
          portalScannedCount === 0);
      const bothFailed =
        (boardAttempted || portalAttempted) &&
        (!boardAttempted || boardFailed) &&
        (!portalAttempted || portalFailed) &&
        totalIngested === 0;

      const statusMessage = bothFailed
        ? `Find jobs failed: ${combinedErrors[0] || 'No jobs found'}`
        : `✓ Found ${totalIngested} new job(s) (${boardIngested} boards, ${portalIngested} portals)${skippedSearchReason ? ' — add keywords in Settings for boards' : ''}`;

      await setScanState({
        inProgress: false,
        type: 'discover',
        currentTerm: undefined,
        statusMessage,
        totalFound,
        newIngested: totalIngested,
        droppedDedup: searchResult?.droppedDedup ?? 0,
        errors: combinedErrors,
        completedAt: Date.now(),
      });

      return {
        ok: !bothFailed,
        newIngested: totalIngested,
        totalFound,
        serverDeduped,
        boardIngested,
        portalIngested,
        boardsSearched,
        portalsSearched,
        errors: combinedErrors,
      };
    } catch (err: any) {
      const msg = err?.message ?? String(err);
      void reportSearchRun({
        run: {
          runType: 'discover',
          triggerSource,
          durationMs: Date.now() - startedAt,
          errors: [msg],
          responsePayload: { ok: false, error: msg },
        },
        getConfig,
      });
      await setScanState({
        inProgress: false,
        type: 'discover',
        statusMessage: `Find jobs error: ${msg}`,
        errors: [msg],
        completedAt: Date.now(),
      });
      return { ok: false, error: msg };
    }
  };

  const executeCaptureActiveTab = async (requestedTabId?: number) => {
    try {
      let activeTab: any;
      if (typeof requestedTabId === 'number') {
        try {
          activeTab = await api.tabs?.get(requestedTabId);
        } catch {}
      }
      if (!activeTab?.id) {
        const tabs = await (api.tabs?.query({ active: true, lastFocusedWindow: true }) ?? []);
        activeTab = tabs?.[0];
      }
      if (!activeTab?.id) {
        const tabs = await (api.tabs?.query({ active: true, currentWindow: true }) ?? []);
        activeTab = tabs?.[0];
      }
      if (!activeTab?.id) {
        return { ok: false, error: 'no active tab found' };
      }

      let extracted: any[] = [];
      let lastExtractionError = '';

      // Tier 0: Direct message to the tab's active content script
      try {
        const res = await sendMessage('content:extractActiveJob', undefined, activeTab.id);
        if (res?.ok && Array.isArray(res.jobs) && res.jobs.length > 0) {
          extracted = res.jobs;
        }
      } catch {
        // Content script might not be injected or responsive, fall through to scripting
      }

      if (!extracted || extracted.length === 0) {
        if (api.scripting?.executeScript) {
          try {
            const results = await api.scripting.executeScript({
              target: { tabId: activeTab.id },
              func: () => {
                const clean = (t) =>
                  (t || '')
                    .replace(/[\r\n\t]+/g, ' ')
                    .replace(/\s{2,}/g, ' ')
                    .trim();
                const getCanon = () =>
                  document.querySelector('link[rel="canonical"]')?.getAttribute('href') ||
                  window.location.href;

                const url = getCanon();
                const host = window.location.hostname.toLowerCase();
                const isDomain = (d) => host === d || host.endsWith('.' + d);
                const isIndeed = isDomain('indeed.com') || host.includes('indeed.');

                const decodeEntities = (str) => {
                  if (typeof str !== 'string' || !str) return '';
                  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
                  return str
                    .replace(/&([a-zA-Z]+);/g, (m, name) => NAMED[name] || m)
                    .replace(/&#([0-9]+);/g, (m, d) => {
                      const cp = Number(d);
                      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
                    })
                    .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => {
                      const cp = parseInt(h, 16);
                      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
                    });
                };

                const jdHtmlToText = (html) => {
                  if (typeof html !== 'string' || !html) return '';
                  const BLOCK_END = /<\/(p|div|ul|ol|h[1-6]|tr|section|article|blockquote)\s*>/gi;
                  const stripped = decodeEntities(html)
                    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
                    .replace(/<br\s*\/?>/gi, '\n')
                    .replace(/<li[^>]*>/gi, '\n- ')
                    .replace(BLOCK_END, '\n')
                    .replace(/<[^>]+>/g, ' ');
                  return decodeEntities(stripped)
                    .replace(/[ \t\u00a0]+/g, ' ')
                    .replace(/ *\n */g, '\n')
                    .replace(/\n{3,}/g, '\n\n')
                    .trim();
                };

                // Tier 1: JSON-LD Schema.org JobPosting
                const scripts = document.querySelectorAll('script[type="application/ld+json"]');
                for (const script of scripts) {
                  try {
                    const content = script.textContent?.trim();
                    if (!content) continue;
                    const data = JSON.parse(content);
                    const items = Array.isArray(data) ? data : data['@graph'] || [data];
                    for (const item of items) {
                      if (!item || typeof item !== 'object') continue;
                      const type = String(item['@type'] || '');
                      if (type === 'JobPosting' || type.includes('JobPosting')) {
                        const title = clean(item.title || item.name);
                        let company = '';
                        if (typeof item.hiringOrganization === 'string')
                          company = clean(item.hiringOrganization);
                        else if (
                          item.hiringOrganization &&
                          typeof item.hiringOrganization === 'object'
                        ) {
                          company = clean(
                            item.hiringOrganization.name || item.hiringOrganization.legalName
                          );
                        }
                        let location = null;
                        if (typeof item.jobLocation === 'string')
                          location = clean(item.jobLocation);
                        else if (item.jobLocation?.address) {
                          const a = item.jobLocation.address;
                          location =
                            typeof a === 'string'
                              ? clean(a)
                              : clean(
                                  [a.addressLocality, a.addressRegion, a.addressCountry]
                                    .filter(Boolean)
                                    .join(', ')
                                );
                        }
                        const description = item.description ? jdHtmlToText(item.description) : '';
                        if (title && description) {
                          return [
                            {
                              title,
                              company: company || 'Company',
                              location: location || null,
                              description,
                              url,
                              source: isDomain('linkedin.com')
                                ? 'linkedin'
                                : isIndeed
                                  ? 'indeed'
                                  : isDomain('lever.co')
                                    ? 'lever'
                                    : isDomain('greenhouse.io')
                                      ? 'greenhouse'
                                      : 'web',
                              postedAt: item.datePosted
                                ? Date.parse(item.datePosted) || null
                                : null,
                            },
                          ];
                        }
                      }
                    }
                  } catch {}
                }

                // Tier 2: Platform-Specific Selectors
                if (isDomain('linkedin.com')) {
                  const titleEl =
                    document.querySelector('.job-details-jobs-unified-top-card__job-title') ||
                    document.querySelector('.jobs-unified-top-card__job-title') ||
                    document.querySelector('h2.job-details-jobs-unified-top-card__job-title') ||
                    document.querySelector('.jobs-details__main-content h1') ||
                    document.querySelector('.topcard__title') ||
                    document.querySelector('h1.t-24') ||
                    document.querySelector('h1');
                  const title = clean(titleEl?.textContent);
                  const companyEl =
                    document.querySelector('.job-details-jobs-unified-top-card__company-name') ||
                    document.querySelector('.jobs-unified-top-card__company-name') ||
                    document.querySelector('a.topcard__org-name-link') ||
                    document.querySelector('a[href*="/company/"]');
                  const company = clean(companyEl?.textContent) || 'LinkedIn Company';
                  const locEl =
                    document.querySelector('.job-details-jobs-unified-top-card__bullet') ||
                    document.querySelector('.jobs-unified-top-card__bullet') ||
                    document.querySelector('.topcard__flavor--bullet');
                  const location = clean(locEl?.textContent) || null;
                  const descEl =
                    document.querySelector('#job-details') ||
                    document.querySelector('.jobs-description-content__text') ||
                    document.querySelector('.jobs-description__content') ||
                    document.querySelector('.jobs-box__html-content') ||
                    document.querySelector('.show-more-less-html__markup') ||
                    document.querySelector('article');
                  const description = descEl
                    ? jdHtmlToText(descEl.innerHTML || descEl.textContent || '')
                    : '';
                  if (title) {
                    return [
                      {
                        title,
                        company,
                        location,
                        description,
                        url,
                        source: 'linkedin',
                        postedAt: null,
                      },
                    ];
                  }
                }

                if (isIndeed) {
                  const titleEl =
                    document.querySelector('[data-testid="jobsearch-JobInfoHeader-title"]') ||
                    document.querySelector('.jobsearch-JobInfoHeader-title') ||
                    document.querySelector('h1');
                  const title = clean(titleEl?.textContent);
                  const companyEl =
                    document.querySelector('[data-testid="inlineHeader-companyName"]') ||
                    document.querySelector('.jobsearch-CompanyInfoContainer a') ||
                    document.querySelector('[data-testid="company-name"]');
                  const company = clean(companyEl?.textContent) || 'Indeed Company';
                  const locEl =
                    document.querySelector('[data-testid="inlineHeader-companyLocation"]') ||
                    document.querySelector('[data-testid="job-location"]');
                  const location = clean(locEl?.textContent) || null;
                  const descEl =
                    document.querySelector('#jobDescriptionText') ||
                    document.querySelector('.jobsearch-JobComponent-description');
                  const description = descEl
                    ? jdHtmlToText(descEl.innerHTML || descEl.textContent || '')
                    : '';
                  if (title) {
                    return [
                      {
                        title,
                        company,
                        location,
                        description,
                        url,
                        source: 'indeed',
                        postedAt: null,
                      },
                    ];
                  }
                }

                if (isDomain('greenhouse.io')) {
                  const titleEl = document.querySelector('h1.app-title, h1.heading, .job-name, h1');
                  const title = clean(titleEl?.textContent);
                  const companyEl = document.querySelector(
                    '.company-name, meta[property="og:site_name"], .header__logo-text'
                  );
                  const company =
                    clean(companyEl?.textContent || companyEl?.getAttribute?.('content')) ||
                    'Greenhouse Company';
                  const locEl = document.querySelector('.location, .body--secondary');
                  const location = clean(locEl?.textContent) || null;
                  const descEl = document.querySelector(
                    '#content, #app_body, .job-description, article'
                  );
                  const description = descEl
                    ? jdHtmlToText(descEl.innerHTML || descEl.textContent || '')
                    : '';
                  if (title) {
                    return [
                      {
                        title,
                        company,
                        location,
                        description,
                        url,
                        source: 'greenhouse',
                        postedAt: null,
                      },
                    ];
                  }
                }

                if (isDomain('lever.co')) {
                  const titleEl =
                    document.querySelector('.posting-headline h2') ||
                    document.querySelector('.posting-headline h1') ||
                    document.querySelector('h2') ||
                    document.querySelector('h1');
                  const title = clean(titleEl?.textContent);
                  const companyEl =
                    document.querySelector('.main-header-logo img') ||
                    document.querySelector('meta[property="og:site_name"]');
                  const company =
                    clean(
                      companyEl?.getAttribute?.('alt') || companyEl?.getAttribute?.('content')
                    ) ||
                    clean(document.title?.split(/[-|–—]/)[0]) ||
                    'Lever Company';
                  const locEl = document.querySelector(
                    '.posting-categories .location, .sort-by-time.posting-category, .posting-category.location'
                  );
                  const location = clean(locEl?.textContent) || null;
                  const descEl =
                    document.querySelector('.section.page-centered') ||
                    document.querySelector('.content') ||
                    document.querySelector('#content') ||
                    document.querySelector('article');
                  const description = descEl
                    ? jdHtmlToText(descEl.innerHTML || descEl.textContent || '')
                    : '';
                  if (title) {
                    return [
                      {
                        title,
                        company,
                        location,
                        description,
                        url,
                        source: 'lever',
                        postedAt: null,
                      },
                    ];
                  }
                }

                // Tier 3: Semantic Main-Text Extraction (career-ops readDom)
                const titleEl = document.querySelector('h1') || document.querySelector('h2');
                const title = clean(titleEl?.textContent);
                const root =
                  document.querySelector(
                    'main, [role="main"], article, #content, #job-description, .job-description, .job-details'
                  ) || document.body;
                let description = '';
                if (root) {
                  const clone = root.cloneNode(true);
                  clone
                    .querySelectorAll(
                      'script, style, nav, header, footer, noscript, svg, button, form, iframe, #jobfoundry-toast'
                    )
                    .forEach((el) => el.remove());
                  description = jdHtmlToText(
                    clone.innerHTML || clone.innerText || clone.textContent || ''
                  );
                }
                const company =
                  clean(
                    document
                      .querySelector('meta[property="og:site_name"]')
                      ?.getAttribute('content') || document.title?.split(/[-|–—]/)[0]
                  ) || 'Company';

                if (title && description.length > 50) {
                  return [
                    {
                      title,
                      company,
                      location: null,
                      description,
                      url,
                      source: 'web',
                      postedAt: null,
                    },
                  ];
                }
                return [];
              },
            });
            extracted = results?.[0]?.result || [];
          } catch (err: any) {
            console.warn('Scripting extraction error:', err);
            lastExtractionError = err?.message || String(err);
          }
        }
      }

      if (!extracted || extracted.length === 0) {
        const errorMsg = lastExtractionError
          ? `could not detect job details (${lastExtractionError}). If you recently reloaded the extension, please refresh this tab.`
          : 'could not detect job details on active tab. If you recently reloaded the extension, please refresh this tab.';
        return { ok: false, error: errorMsg };
      }

      // If Tier 3 generic web extraction was used, enrich with parse-jd endpoint
      if (extracted.length === 1 && extracted[0].source === 'web' && extracted[0].description) {
        try {
          const cfg = await getConfig();
          if (cfg.serverUrl && cfg.apiKey) {
            const parseRes = await fetch(
              `${cfg.serverUrl.replace(/\/$/, '')}/api/v1/jobs/parse-jd`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${cfg.apiKey}`,
                },
                body: JSON.stringify({
                  text: extracted[0].description,
                  url: extracted[0].url,
                }),
              }
            );
            if (parseRes.ok) {
              const parseData = await parseRes.json();
              if (parseData?.ok && parseData.job) {
                extracted[0] = {
                  ...extracted[0],
                  title: parseData.job.title || extracted[0].title,
                  company: parseData.job.company || extracted[0].company,
                  location: parseData.job.location || extracted[0].location,
                  description: parseData.job.description || extracted[0].description,
                };
              }
            }
          }
        } catch {
          // Gracefully continue with client extraction
        }
      }

      const res = await processDiscoveredJobs({ rawJobs: extracted });
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      return { ok: true, job: extracted[0], count: extracted.length };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  };

  onMessage('popup:discoverNow', async () => executeDiscoverNow('manual'));
  onMessage('popup:scanNow', async () => executeScanNow('manual'));
  onMessage('popup:searchBoardsNow', async () => executeSearchBoardsNow('manual'));
  onMessage('popup:captureActiveTab', async ({ data }) => executeCaptureActiveTab(data?.tabId));

  // The workspace may close without running its finally block.
  async function releaseSpray(id: number) {
    const { sprayWorker } = await api.storage.session.get('sprayWorker');
    if (sprayWorker?.owner === id || sprayWorker?.tab === id)
      await api.storage.session.remove('sprayWorker');
  }
  api.tabs.onRemoved?.addListener(releaseSpray);
  api.tabs.onUpdated?.addListener(
    (id: number, change: { status?: string }, tab: { url?: string }) => {
      if (change.status === 'loading' && tab.url === api.runtime.getURL('spray.html'))
        void releaseSpray(id);
    }
  );

  // Dashboard messages can only open the workspace. Consent lives in the extension.
  onMessage('labs:openSpray', async () => {
    const url = api.runtime.getURL('spray.html');
    const existing = (await api.tabs.query({})).find((tab: { url?: string }) => tab.url === url);
    if (existing) {
      await api.tabs.update(existing.id, { active: true });
      await api.windows.update(existing.windowId, { focused: true });
    } else await api.tabs.create({ url });
    return true;
  });
  onMessage('content:jobsDiscovered', async ({ data, sender }) => {
    if (
      sender?.tab?.id != null &&
      sender.tab.url?.startsWith('https://www.naukri.com/') &&
      (await api.storage.session?.get('sprayWorker'))?.sprayWorker?.tab === sender.tab.id
    )
      return { ok: true, ingested: 0 };

    try {
      return await processDiscoveredJobs({ rawJobs: data.jobs });
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  });

  // Watch for scan interval changes safely across browsers
  try {
    storage.watch<Config>('sync:jobfoundry-config', async (newConfig) => {
      if (newConfig?.scanIntervalHours) {
        try {
          await api.alarms?.create(SCAN_ALARM_NAME, {
            periodInMinutes: Math.max(1, newConfig.scanIntervalHours * 60),
          });
        } catch {
          // ignore
        }
      }
    });
  } catch {
    // Fallback for environments where storage.watch is not supported
  }

  try {
    api?.storage?.onChanged?.addListener((changes: any) => {
      const cfg = changes['jobfoundry-config'] || changes['sync:jobfoundry-config'];
      if (cfg?.newValue?.scanIntervalHours) {
        api.alarms
          ?.create?.(SCAN_ALARM_NAME, {
            periodInMinutes: Math.max(1, cfg.newValue.scanIntervalHours * 60),
          })
          .catch?.(() => {});
      }
    });
  } catch {
    // ignore
  }
});
