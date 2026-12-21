import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Job, JobStatus } from '../../types/job';
import { api } from '../../api/client';
import { JobCard } from './JobCard';
import { TriageListItem } from './TriageListItem';
import { JobWorkbench } from './JobWorkbench';
import { KeyboardHelpModal } from './KeyboardHelpModal';
import { filterJobs, FilterCriteria, parseIngestedDaysParam } from '../filters/filterUtils';
import { FeedEmptyState } from './FeedEmptyState';
import {
  ACTIONABLE_FILTER,
  CLOSED_STATUSES,
  PIPELINE_STATUSES,
  getStatusLabel,
} from '../../lib/jobStages';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Search, LayoutList, LayoutGrid, X, Keyboard } from 'lucide-react';
import { IngestionProgressBar } from './IngestionProgressBar';
import { DiscoverSplitButton } from './DiscoverSplitButton';
import { useExtensionBridge } from './useExtensionBridge';

/** Below this width the split triage station collapses to cards. */
const SPLIT_VIEW_MIN_WIDTH = 1080;
const RENDER_BATCH_SIZE = 100;

interface JobFeedProps {
  jobs: Job[];
  totalJobs?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  threshold?: number;
  initialFilters?: Partial<FilterCriteria>;
  selectedJobId?: string;
  onSelectJob: (job: Job) => void;
  onJobUpdated?: (updatedJob: Job) => void;
  onJobDeleted?: (jobId: string) => void;
  onStatusChange?: (jobId: string, newStatus: JobStatus) => Promise<void> | void;
  onRefreshJobs?: () => void;
}

export type SortOption =
  | 'score_desc'
  | 'score_asc'
  | 'created_desc'
  | 'created_asc'
  | 'company_asc'
  | 'title_asc'
  | 'status';

export const JobFeed: React.FC<JobFeedProps> = ({
  jobs,
  totalJobs,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  threshold = 75,
  initialFilters,
  selectedJobId: externalSelectedJobId,
  onSelectJob,
  onJobUpdated,
  onJobDeleted,
  onStatusChange,
  onRefreshJobs,
}) => {
  const {
    isExtensionAvailable,
    scanState,
    bannerDismissed,
    triggerDiscoverJobs,
    triggerSearchBoards,
    triggerScanPortals,
    dismissBanner,
  } = useExtensionBridge(onRefreshJobs);
  const [filters, setFilters] = useState<FilterCriteria>(() => {
    const urlDays =
      typeof window !== 'undefined'
        ? parseIngestedDaysParam(new URLSearchParams(window.location.search).get('days'))
        : undefined;
    return {
      search: initialFilters?.search ?? '',
      status: initialFilters?.status ?? ACTIONABLE_FILTER,
      source: initialFilters?.source ?? 'all',
      minScore: initialFilters?.minScore,
      ingestedWithinDays: initialFilters?.ingestedWithinDays ?? urlDays,
    };
  });
  const [serverDateJobs, setServerDateJobs] = useState<Job[] | null>(null);
  const [serverDateTotal, setServerDateTotal] = useState<number>(0);
  const [loadingDateFilter, setLoadingDateFilter] = useState(false);
  const [loadingMoreDate, setLoadingMoreDate] = useState(false);
  const [dateRefreshTick, setDateRefreshTick] = useState(0);
  const dateFetchSeqRef = useRef(0);
  const DATE_PAGE_SIZE = 200;

  const handleIngestedDaysChange = (days: number | undefined) => {
    setFilters((f) => ({ ...f, ingestedWithinDays: days }));
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        if (days !== undefined) {
          url.searchParams.set('days', String(days));
        } else {
          url.searchParams.delete('days');
        }
        window.history.pushState({}, '', url.toString());
      } catch {}
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      const days = parseIngestedDaysParam(new URLSearchParams(window.location.search).get('days'));
      setFilters((f) => (f.ingestedWithinDays === days ? f : { ...f, ingestedWithinDays: days }));
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  useEffect(() => {
    const days = filters.ingestedWithinDays;
    if (days === undefined) {
      setServerDateJobs(null);
      setServerDateTotal(0);
      setLoadingDateFilter(false);
      setLoadingMoreDate(false);
      return;
    }
    const seq = ++dateFetchSeqRef.current;
    setLoadingDateFilter(true);
    setLoadingMoreDate(false);
    api
      .getJobsPage({
        ingested_within_days: days,
        limit: DATE_PAGE_SIZE,
        offset: 0,
        sort_by: 'fit_score',
        order: 'desc',
      })
      .then((page) => {
        if (seq !== dateFetchSeqRef.current) return;
        setServerDateJobs(page.jobs);
        setServerDateTotal(page.total);
      })
      .catch(() => {
        if (seq !== dateFetchSeqRef.current) return;
        setServerDateJobs(null);
        setServerDateTotal(0);
      })
      .finally(() => {
        if (seq === dateFetchSeqRef.current) setLoadingDateFilter(false);
      });
  }, [filters.ingestedWithinDays, dateRefreshTick]);

  const handleLoadMoreDateJobs = () => {
    const days = filters.ingestedWithinDays;
    if (days === undefined || !serverDateJobs || loadingMoreDate) return;
    const seq = dateFetchSeqRef.current;
    setLoadingMoreDate(true);
    api
      .getJobsPage({
        ingested_within_days: days,
        limit: DATE_PAGE_SIZE,
        offset: serverDateJobs.length,
        sort_by: 'fit_score',
        order: 'desc',
      })
      .then((page) => {
        if (seq !== dateFetchSeqRef.current) return;
        setServerDateJobs((prev) => {
          if (!prev) return page.jobs;
          const seen = new Set(prev.map((j) => j.id));
          return [...prev, ...page.jobs.filter((j) => !seen.has(j.id))];
        });
        setServerDateTotal(page.total);
      })
      .catch(() => {
        // Keep currently loaded filtered rows if loading the next page fails.
      })
      .finally(() => {
        if (seq === dateFetchSeqRef.current) setLoadingMoreDate(false);
      });
  };

  const handleRefreshAll = () => {
    setDateRefreshTick((t) => t + 1);
    onRefreshJobs?.();
  };

  const handleDateAwareStatusChange = async (jobId: string, newStatus: JobStatus) => {
    if (serverDateJobs) {
      setServerDateJobs((prev) =>
        prev ? prev.map((j) => (j.id === jobId ? { ...j, status: newStatus } : j)) : prev
      );
    }
    if (onStatusChange) {
      await onStatusChange(jobId, newStatus);
    }
  };

  const handleDateAwareJobUpdated = (updatedJob: Job) => {
    if (serverDateJobs) {
      setServerDateJobs((prev) =>
        prev ? prev.map((j) => (j.id === updatedJob.id ? updatedJob : j)) : prev
      );
    }
    onJobUpdated?.(updatedJob);
  };

  const handleDateAwareJobDeleted = (jobId: string) => {
    if (serverDateJobs) {
      setServerDateJobs((prev) => (prev ? prev.filter((j) => j.id !== jobId) : prev));
      setServerDateTotal((t) => Math.max(0, t - 1));
    }
    onJobDeleted?.(jobId);
  };

  const [sortOption, setSortOption] = useState<SortOption>('score_desc');
  const [viewMode, setViewMode] = useState<'split' | 'grid'>(() => {
    const saved = localStorage.getItem('jf_feed_view_mode');
    return saved === 'grid' ? 'grid' : 'split';
  });

  // The two-pane triage station needs ~1050px to stay usable. Below that the
  // feed falls back to cards without overwriting the saved preference, so the
  // split view returns when the window grows again.
  const isNarrowViewport = useMediaQuery(`(max-width: ${SPLIT_VIEW_MIN_WIDTH}px)`);
  const effectiveViewMode: 'split' | 'grid' = isNarrowViewport ? 'grid' : viewMode;

  const [activeJobId, setActiveJobId] = useState<string | null>(externalSelectedJobId || null);
  const [renderLimit, setRenderLimit] = useState<number>(RENDER_BATCH_SIZE);

  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastGPressTimeRef = useRef<number>(0);
  const tailoringJobIdRef = useRef<string | null>(null);

  const [hasActiveResume, setHasActiveResume] = useState<boolean | null>(null);
  const isExtensionPaired =
    typeof window !== 'undefined' && localStorage.getItem('jf_extension_paired') === 'true';

  useEffect(() => {
    if (jobs.length === 0) {
      api
        .getActiveResume()
        .then((res) => setHasActiveResume(Boolean(res && res.id)))
        .catch(() => setHasActiveResume(false));
    }
  }, [jobs.length]);

  const handleViewModeChange = (mode: 'split' | 'grid') => {
    setViewMode(mode);
    localStorage.setItem('jf_feed_view_mode', mode);
  };

  const isUsingDateSnapshot = filters.ingestedWithinDays !== undefined && serverDateJobs !== null;
  const activeJobs = isUsingDateSnapshot ? serverDateJobs : jobs;
  const effectiveHasMore = isUsingDateSnapshot ? serverDateJobs.length < serverDateTotal : hasMore;
  const effectiveLoadingMore = isUsingDateSnapshot ? loadingMoreDate : loadingMore;
  const effectiveOnLoadMore = isUsingDateSnapshot ? handleLoadMoreDateJobs : onLoadMore;
  const effectiveLoadedCount = isUsingDateSnapshot ? serverDateJobs.length : jobs.length;

  const availableSources = useMemo(() => {
    return Array.from(new Set(activeJobs.map((j) => j.source))).filter(Boolean);
  }, [activeJobs]);

  const sortedAndFilteredJobs = useMemo(() => {
    const list = filterJobs(activeJobs, filters);
    return [...list].sort((a, b) => {
      switch (sortOption) {
        case 'score_desc': {
          const aScore = a.fit_score ?? -1;
          const bScore = b.fit_score ?? -1;
          if (aScore !== bScore) return bScore - aScore;
          return (b.created_at || 0) - (a.created_at || 0);
        }
        case 'score_asc': {
          const aScore = a.fit_score ?? 999;
          const bScore = b.fit_score ?? 999;
          if (aScore !== bScore) return aScore - bScore;
          return (b.created_at || 0) - (a.created_at || 0);
        }
        case 'created_asc':
          return (a.created_at || 0) - (b.created_at || 0);
        case 'company_asc':
          return (a.company || '').localeCompare(b.company || '');
        case 'title_asc':
          return (a.title || '').localeCompare(b.title || '');
        case 'status':
          return (a.status || '').localeCompare(b.status || '');
        case 'created_desc':
        default:
          return (b.created_at || 0) - (a.created_at || 0);
      }
    });
  }, [activeJobs, filters, sortOption]);

  // Synchronize when external selection changes
  useEffect(() => {
    if (externalSelectedJobId) {
      setActiveJobId(externalSelectedJobId);
    }
  }, [externalSelectedJobId]);

  // Keep active job valid within current filtered/sorted view
  const previousJobIdsRef = useRef<string[]>([]);
  useEffect(() => {
    const ids = sortedAndFilteredJobs.map((j) => j.id);
    const previousIds = previousJobIdsRef.current;

    if (ids.length === 0) {
      setActiveJobId(null);
    } else if (!activeJobId || !ids.includes(activeJobId)) {
      // When the active job leaves the queue (e.g. it was just marked
      // Applied), advance to whatever now occupies its slot rather than
      // snapping back to the top of the list.
      const targetId = activeJobId;
      const previousIndex = targetId ? previousIds.findIndex((id) => id === targetId) : 0;
      const nextIndex = Math.min(Math.max(previousIndex, 0), ids.length - 1);
      const nextId = ids.at(nextIndex);
      setActiveJobId(nextId ?? null);
    }

    previousJobIdsRef.current = ids;
  }, [sortedAndFilteredJobs, activeJobId]);

  // Global keyboard shortcuts for triage station
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const isInputFocused = Boolean(
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('.user-menu-dropdown')) ||
          Boolean(target.closest('.user-menu-container')) ||
          (!isHelpModalOpen && Boolean(target.closest('.modal-content'))))
      );

      if (isInputFocused) {
        if (e.key === 'Escape' && target) {
          target.blur();
        }
        return;
      }

      // Cmd+K or Ctrl+K to search
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      // Ignore single-key triage shortcuts when modifier keys are held (e.g. Ctrl+S, Ctrl+A, Alt+Left)
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      // If help modal is open, only allow Escape or ? to close it
      if (isHelpModalOpen) {
        if (e.key === 'Escape' || e.key === '?') {
          e.preventDefault();
          setIsHelpModalOpen(false);
        }
        return;
      }

      // If any other modal dialog or open popup menu is present, do not execute feed triage shortcuts
      if (
        Boolean(document.querySelector('.user-menu-dropdown')) ||
        Boolean(document.querySelector('[role="dialog"]')) ||
        Boolean(document.querySelector('[role="menu"]')) ||
        Boolean(document.querySelector('.modal-backdrop')) ||
        Boolean(document.querySelector('.popover-panel'))
      ) {
        return;
      }

      // / to search
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      // ? to open help modal
      if (e.key === '?') {
        e.preventDefault();
        setIsHelpModalOpen(true);
        return;
      }

      if (sortedAndFilteredJobs.length === 0 || effectiveViewMode !== 'split') return;

      const currentIndex = sortedAndFilteredJobs.findIndex((j) => j.id === activeJobId);

      // Vim movement: j or Down arrow
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIndex = currentIndex < sortedAndFilteredJobs.length - 1 ? currentIndex + 1 : 0;
        const targetJob = sortedAndFilteredJobs[nextIndex];
        setActiveJobId(targetJob.id);
        const el = document.querySelector(`[data-job-id="${targetJob.id}"]`);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        return;
      }

      // Vim movement: k or Up arrow
      if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIndex = currentIndex > 0 ? currentIndex - 1 : sortedAndFilteredJobs.length - 1;
        const targetJob = sortedAndFilteredJobs[prevIndex];
        setActiveJobId(targetJob.id);
        const el = document.querySelector(`[data-job-id="${targetJob.id}"]`);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        return;
      }

      // Vim movement: gg (top of list)
      if (e.key === 'g') {
        const now = Date.now();
        if (now - lastGPressTimeRef.current < 500) {
          e.preventDefault();
          const targetJob = sortedAndFilteredJobs[0];
          setActiveJobId(targetJob.id);
          const el = document.querySelector(`[data-job-id="${targetJob.id}"]`);
          if (el && typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
          lastGPressTimeRef.current = 0;
        } else {
          lastGPressTimeRef.current = now;
        }
        return;
      }

      // Vim movement: G (Shift+G, bottom of list)
      if (e.key === 'G') {
        e.preventDefault();
        const targetJob = sortedAndFilteredJobs[sortedAndFilteredJobs.length - 1];
        setActiveJobId(targetJob.id);
        const el = document.querySelector(`[data-job-id="${targetJob.id}"]`);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        return;
      }

      // Open listing: o or O (or Enter when not focused on an interactive button/link)
      const isInteractiveTarget = Boolean(
        target &&
        typeof target.getAttribute === 'function' &&
        (target.tagName === 'BUTTON' ||
          target.tagName === 'A' ||
          target.getAttribute('role') === 'button')
      );

      if (e.key === 'o' || e.key === 'O' || (e.key === 'Enter' && !isInteractiveTarget)) {
        const activeJob = sortedAndFilteredJobs.find((j) => j.id === activeJobId);
        if (activeJob?.url) {
          e.preventDefault();
          window.open(activeJob.url, '_blank', 'noopener,noreferrer');
        }
        return;
      }

      // Save/Star toggle: s
      if (e.key === 's' || e.key === 'S') {
        const activeJob = sortedAndFilteredJobs.find((j) => j.id === activeJobId);
        if (activeJob && onStatusChange) {
          e.preventDefault();
          const nextStatus: JobStatus = activeJob.status === 'saved' ? 'new' : 'saved';
          onStatusChange(activeJob.id, nextStatus);
        }
        return;
      }

      // Archive job: e
      if (e.key === 'e' || e.key === 'E') {
        const activeJob = sortedAndFilteredJobs.find((j) => j.id === activeJobId);
        if (activeJob && onStatusChange) {
          e.preventDefault();
          onStatusChange(activeJob.id, 'archived');
        }
        return;
      }

      // Mark Applied: a
      if (e.key === 'a' || e.key === 'A') {
        const activeJob = sortedAndFilteredJobs.find((j) => j.id === activeJobId);
        if (activeJob && onStatusChange) {
          e.preventDefault();
          onStatusChange(activeJob.id, 'applied');
        }
        return;
      }

      // Tailor CV: t (guarded against concurrent requests)
      if (e.key === 't' || e.key === 'T') {
        const activeJob = sortedAndFilteredJobs.find((j) => j.id === activeJobId);
        if (
          activeJob &&
          activeJob.status !== 'tailored' &&
          !activeJob.tailored_resume_id &&
          tailoringJobIdRef.current !== activeJob.id
        ) {
          e.preventDefault();
          tailoringJobIdRef.current = activeJob.id;
          api
            .tailor(activeJob.id)
            .then((res) => {
              if (onJobUpdated) onJobUpdated(res.job);
            })
            .catch((err) => {
              alert(err.message || 'Failed to tailor CV');
            })
            .finally(() => {
              tailoringJobIdRef.current = null;
            });
        }
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [sortedAndFilteredJobs, activeJobId, onStatusChange, onJobUpdated, isHelpModalOpen]);

  const hasActiveFilters =
    Boolean(filters.search) ||
    (filters.status !== 'all' && filters.status !== ACTIONABLE_FILTER) ||
    filters.source !== 'all' ||
    filters.minScore !== undefined ||
    filters.ingestedWithinDays !== undefined;

  const isQueueView = (filters.status ?? ACTIONABLE_FILTER) === ACTIONABLE_FILTER;

  // How many jobs the queue is holding back, so hiding applied work is never
  // silent.
  const hiddenCount = useMemo(() => {
    if (!isQueueView) return 0;
    return (
      filterJobs(activeJobs, { ...filters, status: 'all' }).length - sortedAndFilteredJobs.length
    );
  }, [activeJobs, filters, isQueueView, sortedAndFilteredJobs.length]);

  const resetFilters = () => {
    setFilters({
      search: '',
      status: 'all',
      source: 'all',
      minScore: undefined,
      ingestedWithinDays: undefined,
    });
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('days');
        window.history.pushState({}, '', url.toString());
      } catch {}
    }
  };

  useEffect(() => {
    setRenderLimit(RENDER_BATCH_SIZE);
  }, [filters, sortOption, effectiveViewMode]);

  // Ensure keyboard navigation (e.g. G or J/K past the window) keeps the active row rendered.
  useEffect(() => {
    if (!activeJobId) return;
    const idx = sortedAndFilteredJobs.findIndex((j) => j.id === activeJobId);
    if (idx >= renderLimit) {
      setRenderLimit(idx + RENDER_BATCH_SIZE);
    }
  }, [activeJobId, sortedAndFilteredJobs, renderLimit]);

  const visibleJobs = useMemo(() => {
    return sortedAndFilteredJobs.slice(0, renderLimit);
  }, [sortedAndFilteredJobs, renderLimit]);

  const knownTotal =
    typeof totalJobs === 'number' && totalJobs >= jobs.length ? totalJobs : jobs.length;
  const effectiveKnownTotal = isUsingDateSnapshot ? serverDateTotal : knownTotal;

  const activeJob = useMemo(() => {
    return (
      sortedAndFilteredJobs.find((j) => j.id === activeJobId) || sortedAndFilteredJobs[0] || null
    );
  }, [sortedAndFilteredJobs, activeJobId]);

  // Decide what fills the feed before rendering so each branch stays readable.
  let content: React.ReactNode;
  if (sortedAndFilteredJobs.length === 0) {
    content = (
      <FeedEmptyState
        isQueueView={isQueueView}
        hasActiveFilters={hasActiveFilters}
        totalJobs={jobs.length}
        hasActiveResume={hasActiveResume}
        isExtensionPaired={isExtensionPaired || isExtensionAvailable}
        onShowAll={() => {
          setFilters((f) => ({ ...f, status: 'all' }));
        }}
        onResetFilters={resetFilters}
        onDiscoverJobs={triggerDiscoverJobs}
        onSearchBoards={triggerSearchBoards}
        onScanPortals={triggerScanPortals}
        scanState={scanState}
        isScanning={Boolean(scanState?.inProgress)}
      />
    );
  } else if (effectiveViewMode === 'split') {
    content = (
      <div className="triage-station">
        {/* Master List Pane */}
        <div className="triage-list-container">
          <div className="triage-list-header">
            <span>Jobs Queue ({sortedAndFilteredJobs.length})</span>
            <span>Use J / K to step</span>
          </div>
          <div className="triage-list-scroll">
            {visibleJobs.map((job) => (
              <div key={job.id} data-job-id={job.id}>
                <TriageListItem
                  job={job}
                  threshold={threshold}
                  isActive={job.id === activeJob?.id}
                  onSelect={() => setActiveJobId(job.id)}
                />
              </div>
            ))}
            {(sortedAndFilteredJobs.length > renderLimit ||
              (effectiveHasMore && effectiveOnLoadMore)) && (
              <div
                style={{
                  padding: '0.75rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.5rem',
                  alignItems: 'center',
                }}
              >
                {sortedAndFilteredJobs.length > renderLimit && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setRenderLimit((prev) => prev + RENDER_BATCH_SIZE)}
                    style={{ width: '100%' }}
                  >
                    Show more ({sortedAndFilteredJobs.length - renderLimit} remaining in view)
                  </button>
                )}
                {effectiveHasMore && effectiveOnLoadMore && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={effectiveOnLoadMore}
                    disabled={effectiveLoadingMore}
                    style={{ width: '100%' }}
                  >
                    {effectiveLoadingMore
                      ? 'Loading more jobs…'
                      : `Load more from server (${effectiveKnownTotal - effectiveLoadedCount} remaining)`}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Workbench Detail Pane */}
        <JobWorkbench
          job={activeJob}
          threshold={threshold}
          onStatusChange={handleDateAwareStatusChange}
          onJobUpdated={handleDateAwareJobUpdated}
          onDeleteJob={handleDateAwareJobDeleted}
        />
      </div>
    );
  } else {
    content = (
      <>
        <div className="job-grid">
          {visibleJobs.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              threshold={threshold}
              onSelect={onSelectJob}
              onTailored={handleDateAwareJobUpdated}
              onStatusChange={handleDateAwareStatusChange}
            />
          ))}
        </div>
        {(sortedAndFilteredJobs.length > renderLimit ||
          (effectiveHasMore && effectiveOnLoadMore)) && (
          <div
            style={{
              marginTop: '1rem',
              display: 'flex',
              justifyContent: 'center',
              gap: '0.75rem',
              flexWrap: 'wrap',
            }}
          >
            {sortedAndFilteredJobs.length > renderLimit && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setRenderLimit((prev) => prev + RENDER_BATCH_SIZE)}
              >
                Show more ({sortedAndFilteredJobs.length - renderLimit} remaining in view)
              </button>
            )}
            {effectiveHasMore && effectiveOnLoadMore && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={effectiveOnLoadMore}
                disabled={effectiveLoadingMore}
              >
                {effectiveLoadingMore
                  ? 'Loading more jobs…'
                  : `Load more from server (${effectiveKnownTotal - effectiveLoadedCount} remaining)`}
              </button>
            )}
          </div>
        )}
      </>
    );
  }

  return (
    <div>
      {/* Keyboard Help Modal */}
      <KeyboardHelpModal isOpen={isHelpModalOpen} onClose={() => setIsHelpModalOpen(false)} />

      {/* Live Ingestion Progress Banner */}
      <IngestionProgressBar
        scanState={scanState}
        bannerDismissed={bannerDismissed}
        onDismiss={dismissBanner}
        onRefreshFeed={handleRefreshAll}
      />

      {/* Filters and Sorting Bar */}
      <div className="filters-bar">
        <div className="search-input-wrapper">
          <span className="search-icon" style={{ display: 'flex', alignItems: 'center' }}>
            <Search size={15} />
          </span>
          <input
            ref={searchInputRef}
            type="text"
            placeholder="Search title, company, skills…"
            value={filters.search || ''}
            onChange={(e) => {
              setFilters((f) => ({ ...f, search: e.target.value }));
            }}
            className="input-text"
          />
        </div>

        <div className="filters-controls">
          {/* Sort Controls */}
          <select
            value={sortOption}
            onChange={(e) => {
              setSortOption(e.target.value as SortOption);
            }}
            className="select-input"
            style={{ fontWeight: 600, borderLeft: '3px solid var(--accent-primary)' }}
            title="Sort jobs list"
          >
            <option value="score_desc">Highest Fit Score</option>
            <option value="score_asc">Lowest Fit Score</option>
            <option value="created_desc">Newest Ingested</option>
            <option value="created_asc">Oldest Ingested</option>
            <option value="company_asc">Company (A → Z)</option>
            <option value="title_asc">Role Title (A → Z)</option>
            <option value="status">Application Status</option>
          </select>

          <select
            value={filters.status ?? ACTIONABLE_FILTER}
            onChange={(e) => {
              setFilters((f) => ({ ...f, status: e.target.value }));
            }}
            className="select-input"
            aria-label="Filter by pipeline stage"
            title="Filter by pipeline stage"
          >
            <optgroup label="Queue">
              <option value={ACTIONABLE_FILTER}>Needs Action</option>
              <option value="all">All Stages</option>
            </optgroup>
            <optgroup label="Pipeline">
              {PIPELINE_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {getStatusLabel(status)}
                </option>
              ))}
            </optgroup>
            <optgroup label="Closed & system">
              {CLOSED_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {getStatusLabel(status)}
                </option>
              ))}
            </optgroup>
          </select>

          <select
            value={filters.source || 'all'}
            onChange={(e) => {
              setFilters((f) => ({ ...f, source: e.target.value }));
            }}
            className="select-input"
            aria-label="Filter by source"
          >
            <option value="all">All Sources</option>
            {availableSources.map((source) => (
              <option key={source} value={source}>
                {source}
              </option>
            ))}
          </select>

          <select
            value={filters.minScore !== undefined ? String(filters.minScore) : 'all'}
            onChange={(e) => {
              setFilters((f) => ({
                ...f,
                minScore: e.target.value === 'all' ? undefined : Number(e.target.value),
              }));
            }}
            className="select-input"
            aria-label="Filter by fit score"
          >
            <option value="all">All Fit Scores</option>
            <option value={String(threshold)}>Qualified (≥ {threshold}%)</option>
            <option value="50">Medium Fit (≥ 50%)</option>
            <option value="0">Any Scored</option>
          </select>

          <select
            value={
              filters.ingestedWithinDays !== undefined ? String(filters.ingestedWithinDays) : 'all'
            }
            onChange={(e) => {
              handleIngestedDaysChange(
                e.target.value === 'all' ? undefined : Number(e.target.value)
              );
            }}
            className="select-input"
            aria-label="Filter by ingested date"
            title={
              loadingDateFilter
                ? 'Loading matching jobs from server…'
                : 'Filter by when job was ingested'
            }
          >
            <option value="all">Any Time</option>
            <option value="1">Last 24 hours</option>
            <option value="3">Last 3 days</option>
            <option value="7">Last 7 days</option>
            <option value="14">Last 14 days</option>
            <option value="30">Last 30 days</option>
          </select>

          {hasActiveFilters && (
            <button
              onClick={resetFilters}
              className="btn btn-secondary btn-sm filters-clear"
              style={{
                fontSize: '0.8rem',
                padding: '0.35rem 0.75rem',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
              }}
            >
              <X size={13} /> Clear
            </button>
          )}

          {/* Quick Job Discovery Actions */}
          <DiscoverSplitButton
            onDiscoverJobs={triggerDiscoverJobs}
            onSearchBoards={triggerSearchBoards}
            onScanPortals={triggerScanPortals}
            scanState={scanState}
          />

          {/* View Mode Switcher — split view is hidden when the viewport can't fit it */}
          {!isNarrowViewport && (
            <div className="view-segmented-control">
              <button
                type="button"
                className={`view-toggle-btn ${effectiveViewMode === 'split' ? 'active' : ''}`}
                onClick={() => handleViewModeChange('split')}
                title="Split Triage View"
              >
                <LayoutList size={14} /> Split View
              </button>
              <button
                type="button"
                className={`view-toggle-btn ${effectiveViewMode === 'grid' ? 'active' : ''}`}
                onClick={() => handleViewModeChange('grid')}
                title="Grid Cards View"
              >
                <LayoutGrid size={14} /> Cards
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Keyboard Shortcut Hint Bar */}
      <div
        className="keyboard-hint-bar"
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>Quick Triage:</span>
          <span className="keyboard-hint-item">
            <span className="kbd-pill">J</span> / <span className="kbd-pill">K</span> Next/Prev
          </span>
          <span className="keyboard-hint-item">
            <span className="kbd-pill">O</span> Open Post
          </span>
          <span className="keyboard-hint-item">
            <span className="kbd-pill">S</span> Save
          </span>
          <span className="keyboard-hint-item">
            <span className="kbd-pill">E</span> Archive
          </span>
          <span className="keyboard-hint-item">
            <span className="kbd-pill">A</span> Apply
          </span>
          <span className="keyboard-hint-item">
            <span className="kbd-pill">T</span> Tailor
          </span>
          <span className="keyboard-hint-item">
            <span className="kbd-pill">/</span> Search
          </span>
        </div>
        <button
          onClick={() => setIsHelpModalOpen(true)}
          className="btn btn-secondary btn-sm"
          style={{
            fontSize: '0.75rem',
            padding: '0.2rem 0.5rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.3rem',
            marginLeft: 'auto',
          }}
          title="View all shortcuts (press ?)"
        >
          <Keyboard size={13} /> Shortcuts{' '}
          <span className="kbd-pill" style={{ marginLeft: 2 }}>
            ?
          </span>
        </button>
      </div>

      {/* Results Header Info */}
      <div className="feed-results-meta">
        <div>
          Showing <strong>{sortedAndFilteredJobs.length}</strong> of{' '}
          {jobs.length < knownTotal ? `${jobs.length} loaded` : knownTotal} jobs
          {jobs.length < knownTotal && (
            <span style={{ marginLeft: '0.5rem', color: 'var(--text-muted)' }}>
              ({knownTotal} total in DB
              {onLoadMore && (
                <button
                  type="button"
                  onClick={onLoadMore}
                  disabled={loadingMore}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--accent-primary)',
                    cursor: loadingMore ? 'default' : 'pointer',
                    padding: '0 0.25rem',
                    font: 'inherit',
                    fontWeight: 500,
                  }}
                >
                  {loadingMore ? '· Loading…' : '· Load more'}
                </button>
              )}
              )
            </span>
          )}
          {hasActiveFilters && (
            <span style={{ marginLeft: '0.5rem', color: 'var(--accent-primary)', fontWeight: 500 }}>
              (filtered)
            </span>
          )}
          {hiddenCount > 0 && (
            <span style={{ marginLeft: '0.5rem', color: 'var(--text-muted)' }}>
              · {hiddenCount} applied/closed hidden
              <button
                type="button"
                onClick={() => {
                  setFilters((f) => ({ ...f, status: 'all' }));
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--accent-primary)',
                  cursor: 'pointer',
                  padding: '0 0.25rem',
                  font: 'inherit',
                  fontWeight: 500,
                }}
              >
                Show all
              </button>
            </span>
          )}
        </div>
        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          Sorted by:{' '}
          <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
            {sortOption === 'score_desc' && 'Highest Fit Score'}
            {sortOption === 'score_asc' && 'Lowest Fit Score'}
            {sortOption === 'created_desc' && 'Newest Ingested'}
            {sortOption === 'created_asc' && 'Oldest Ingested'}
            {sortOption === 'company_asc' && 'Company A-Z'}
            {sortOption === 'title_asc' && 'Role Title A-Z'}
            {sortOption === 'status' && 'Status'}
          </span>
        </div>
      </div>

      {/* Content Rendering: Empty State, Split Triage Station, or Cards Grid */}
      {content}
    </div>
  );
};
