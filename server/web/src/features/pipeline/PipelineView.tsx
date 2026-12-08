import React, { useState, useEffect } from 'react';
import { api, type FunnelData } from '../../api/client';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { PipelineFunnel } from './PipelineFunnel';

interface PipelineJob {
  id: string;
  job_id?: string;
  title: string;
  company: string;
  source: string;
  location?: string;
  status: string;
  fit_score: number | null;
  has_description: boolean | number;
  created_at: number;
  updated_at: number;
}

interface ExtensionSearchRun {
  id: string;
  createdAt: number;
  runType?: 'discover' | 'search' | 'scan';
  triggerSource?: 'manual' | 'scheduled' | 'shortcut';
  durationMs?: number;
  termsSearched: string[];
  boardsSearched: string[];
  portalsSearched?: string[];
  totalFound: number;
  afterLocationFilter: number;
  afterNormalize: number;
  afterExtensionDedup: number;
  serverIngested: number;
  serverDeduped: number;
  errors: string[];
  sampleDropped: Array<{
    title: string;
    company: string;
    location: string;
    source: string;
    url: string;
    dropReason: string;
  }>;
  responsePayload?: Record<string, unknown> | null;
}

interface PipelineStats {
  total: number;
  unscored: number;
  scored: number;
  tailored: number;
  failed: number;
}

export const PipelineView: React.FC<{
  onSelectJob?: (jobId: string) => void;
}> = ({ onSelectJob }) => {
  const [stats, setStats] = useState<PipelineStats>({
    total: 0,
    unscored: 0,
    scored: 0,
    tailored: 0,
    failed: 0,
  });
  const [jobs, setJobs] = useState<PipelineJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [funnelData, setFunnelData] = useState<FunnelData | null>(null);
  const [searchRuns, setSearchRuns] = useState<ExtensionSearchRun[]>([]);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [showRunHistory, setShowRunHistory] = useState(true);
  const [filter, setFilter] = useState<
    'all' | 'unscored' | 'scored' | 'tailored' | 'failed' | 'invalid'
  >('all');
  const [activeResumeLoaded, setActiveResumeLoaded] = useState<boolean | null>(null);

  const [sortField, setSortField] = useState<
    'title' | 'company' | 'source' | 'has_description' | 'fit_score' | 'status' | 'updated_at'
  >('updated_at');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [sanitizingId, setSanitizingId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    id: string;
    text: string;
    isError?: boolean;
  } | null>(null);

  const fetchPipelineData = async () => {
    setLoading(true);
    try {
      const [statsData, jobsData, activeResume, funnelRes, runsData] = await Promise.all([
        api
          .getPipelineStats()
          .catch(() => ({ total: 0, unscored: 0, scored: 0, tailored: 0, failed: 0 })),
        api.getPipelineJobs({ sort_by: sortField, order: sortOrder }).catch(() => []),
        api.getActiveResume().catch(() => null),
        api.getFunnelStats().catch(() => null),
        api.getExtensionSearchRuns().catch(() => []),
      ]);
      setStats(statsData);
      setJobs(jobsData);
      setActiveResumeLoaded(Boolean(activeResume?.resume));
      if (funnelRes) {
        setFunnelData(funnelRes);
      }
      setSearchRuns(runsData);
    } catch (err) {
      console.error('Failed to load pipeline data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPipelineData();
  }, []);

  const handleSortHeader = (
    field:
      'title' | 'company' | 'source' | 'has_description' | 'fit_score' | 'status' | 'updated_at'
  ) => {
    if (sortField === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortOrder(field === 'fit_score' || field === 'updated_at' ? 'desc' : 'asc');
    }
  };

  const handleSanitizeJob = async (job: PipelineJob) => {
    const targetId = job.job_id || job.id;
    setSanitizingId(targetId);
    setActionFeedback(null);
    try {
      const res = await api.sanitizeJob(targetId, { refetch: true });
      setActionFeedback({
        id: targetId,
        text: `Sanitized: "${res.job.title}"`,
      });
      fetchPipelineData();
    } catch (err: any) {
      setActionFeedback({
        id: targetId,
        text: `Failed: ${err.message}`,
        isError: true,
      });
    } finally {
      setSanitizingId(null);
    }
  };

  const filteredJobs = jobs.filter((j) => {
    if (filter === 'unscored')
      return j.fit_score === null && j.status !== 'failed' && j.status !== 'invalid_job';
    if (filter === 'scored') return j.fit_score !== null;
    if (filter === 'tailored') return j.status === 'tailored';
    if (filter === 'invalid') return j.status === 'invalid_job';
    if (filter === 'failed')
      return (
        j.status === 'failed' ||
        j.status === 'tailor_failed' ||
        (!j.has_description && j.fit_score === null)
      );
    return true;
  });

  const sortedJobs = [...filteredJobs].sort((a, b) => {
    let cmp = 0;
    if (sortField === 'title') {
      cmp = (a.title || '').localeCompare(b.title || '');
    } else if (sortField === 'company') {
      cmp = (a.company || '').localeCompare(b.company || '');
    } else if (sortField === 'source') {
      cmp = (a.source || '').localeCompare(b.source || '');
    } else if (sortField === 'has_description') {
      const aDesc = a.has_description ? 1 : 0;
      const bDesc = b.has_description ? 1 : 0;
      cmp = aDesc - bDesc;
    } else if (sortField === 'fit_score') {
      const aScore = a.fit_score ?? -1;
      const bScore = b.fit_score ?? -1;
      cmp = aScore - bScore;
    } else if (sortField === 'status') {
      cmp = (a.status || '').localeCompare(b.status || '');
    } else {
      cmp = (a.updated_at || 0) - (b.updated_at || 0);
    }
    return sortOrder === 'asc' ? cmp : -cmp;
  });

  const renderSortIndicator = (
    field:
      'title' | 'company' | 'source' | 'has_description' | 'fit_score' | 'status' | 'updated_at'
  ) => {
    if (sortField !== field) {
      return <span style={{ opacity: 0.25, marginLeft: '0.35rem' }}>⇅</span>;
    }
    return (
      <span style={{ color: 'var(--accent-primary)', marginLeft: '0.35rem', fontWeight: 'bold' }}>
        {sortOrder === 'asc' ? '▲' : '▼'}
      </span>
    );
  };

  return (
    <ErrorBoundary fallbackTitle="Pipeline View Error">
      <div style={{ maxWidth: '1200px', margin: '0 auto', padding: '1.5rem 1rem' }}>
        {/* Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '1.5rem',
          }}
        >
          <div>
            <h1
              style={{
                fontSize: '1.5rem',
                fontWeight: 700,
                margin: 0,
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
              }}
            >
              <span>⚡</span> Job & Resume Pipeline Monitor
            </h1>
            <p
              style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', marginTop: '0.25rem' }}
            >
              Inspect ingestion, automated fit screening, resume tailoring, and queue health.
            </p>
          </div>
          <button
            onClick={fetchPipelineData}
            disabled={loading}
            className="btn btn-secondary btn-sm"
          >
            {loading ? 'Refreshing...' : '🔄 Refresh Queue'}
          </button>
        </div>

        {/* Action Feedback Banner */}
        {actionFeedback && (
          <div
            style={{
              padding: '0.75rem 1rem',
              borderRadius: 'var(--radius-md)',
              marginBottom: '1rem',
              fontSize: '0.875rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: actionFeedback.isError
                ? 'rgba(239, 68, 68, 0.15)'
                : 'rgba(16, 185, 129, 0.15)',
              border: `1px solid ${actionFeedback.isError ? 'rgba(239, 68, 68, 0.3)' : 'rgba(16, 185, 129, 0.3)'}`,
              color: actionFeedback.isError ? '#fca5a5' : '#86efac',
            }}
          >
            <span>{actionFeedback.text}</span>
            <button
              onClick={() => setActionFeedback(null)}
              style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>
        )}

        {/* Master Resume Prerequisite Alert */}
        {activeResumeLoaded === false && (
          <div
            style={{
              background: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.3)',
              borderRadius: 'var(--radius-md)',
              padding: '1rem 1.25rem',
              marginBottom: '1.5rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div>
              <div
                style={{
                  fontWeight: 600,
                  color: 'var(--color-yellow, #f59e0b)',
                  marginBottom: '0.2rem',
                }}
              >
                ⚠️ No Active Master Resume Detected
              </div>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                The background worker will skip fit screening and tailoring until you upload a base
                JSON Resume.
              </div>
            </div>
            <a
              href="/settings?tab=profile"
              className="btn btn-primary btn-sm"
              style={{ textDecoration: 'none' }}
            >
              Upload Resume →
            </a>
          </div>
        )}

        {/* Pipeline Flow Metrics */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: '1rem',
            marginBottom: '2rem',
          }}
        >
          <div
            className="card"
            style={{ padding: '1.25rem', borderLeft: '4px solid var(--accent-primary)' }}
          >
            <div
              style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}
            >
              1. Ingested Jobs
            </div>
            <div style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0.35rem 0' }}>
              {stats.total}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
              Scraped from active portals
            </div>
          </div>

          <div
            className="card"
            style={{ padding: '1.25rem', borderLeft: '4px solid var(--color-yellow, #f59e0b)' }}
          >
            <div
              style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}
            >
              2. Pending Fit Score
            </div>
            <div
              style={{
                fontSize: '1.75rem',
                fontWeight: 700,
                margin: '0.35rem 0',
                color: 'var(--color-yellow, #f59e0b)',
              }}
            >
              {stats.unscored}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
              Queued for LLM screener
            </div>
          </div>

          <div
            className="card"
            style={{ padding: '1.25rem', borderLeft: '4px solid var(--color-green, #10b981)' }}
          >
            <div
              style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}
            >
              3. Evaluated & Scored
            </div>
            <div
              style={{
                fontSize: '1.75rem',
                fontWeight: 700,
                margin: '0.35rem 0',
                color: 'var(--color-green, #10b981)',
              }}
            >
              {stats.scored}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
              Matched against resume skills
            </div>
          </div>

          <div className="card" style={{ padding: '1.25rem', borderLeft: '4px solid #a855f7' }}>
            <div
              style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}
            >
              4. Tailored Resumes
            </div>
            <div
              style={{
                fontSize: '1.75rem',
                fontWeight: 700,
                margin: '0.35rem 0',
                color: '#a855f7',
              }}
            >
              {stats.tailored}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
              PDF & ATS artifacts generated
            </div>
          </div>
        </div>

        {/* Application Conversion Funnel (Issue #152) */}
        <PipelineFunnel data={funnelData ?? undefined} loading={loading} />

        {/* Extension Discovery & Scan Run History */}
        {searchRuns.length > 0 && (
          <div className="card" style={{ padding: '1.25rem', marginBottom: '1.5rem' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '1rem',
                flexWrap: 'wrap',
                marginBottom: '0.75rem',
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: '1rem', color: 'var(--text-primary)' }}>
                  Extension Run History &amp; Diagnostics ({searchRuns.length})
                </h3>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  Latest run ({new Date(searchRuns[0].createdAt).toLocaleString()}) ·{' '}
                  {searchRuns[0].runType === 'discover'
                    ? 'Find Jobs (Boards + Portals)'
                    : searchRuns[0].runType === 'scan'
                      ? 'Scan Portals'
                      : 'Search Boards'}{' '}
                  ({searchRuns[0].triggerSource ?? 'manual'})
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setShowRunHistory((prev) => !prev);
                }}
              >
                {showRunHistory ? 'Collapse History' : `Show All Runs (${searchRuns.length})`}
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                gap: '0.75rem',
              }}
            >
              {[
                { label: 'Raw Found', value: searchRuns[0].totalFound },
                { label: 'After Location', value: searchRuns[0].afterLocationFilter },
                { label: 'After Normalize', value: searchRuns[0].afterNormalize },
                { label: 'After Ext Dedup', value: searchRuns[0].afterExtensionDedup },
                { label: 'Server Ingested', value: searchRuns[0].serverIngested },
                { label: 'Already in DB', value: searchRuns[0].serverDeduped },
              ].map((step) => (
                <div
                  key={step.label}
                  style={{
                    padding: '0.65rem 0.75rem',
                    borderRadius: 'var(--radius-sm, 6px)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-input)',
                  }}
                >
                  <div
                    style={{
                      fontSize: '0.7rem',
                      color: 'var(--text-muted)',
                      textTransform: 'uppercase',
                    }}
                  >
                    {step.label}
                  </div>
                  <div
                    style={{ fontSize: '1.25rem', fontWeight: 700, color: 'var(--text-primary)' }}
                  >
                    {step.value}
                  </div>
                </div>
              ))}
            </div>

            {showRunHistory && (
              <div style={{ marginTop: '1rem', overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr
                      style={{
                        borderBottom: '1px solid var(--border-subtle)',
                        color: 'var(--text-muted)',
                        textAlign: 'left',
                      }}
                    >
                      <th style={{ padding: '0.45rem 0.5rem' }}>Time</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Type</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Trigger</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Sources</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Found</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Ingested</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Duration</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Status</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {searchRuns.map((run) => {
                      const isExpanded = expandedRunId === run.id;
                      const typeLabel =
                        run.runType === 'discover'
                          ? 'Discover'
                          : run.runType === 'scan'
                            ? 'Portals'
                            : 'Boards';
                      const boardsCount = run.boardsSearched.length;
                      const portalsCount = run.portalsSearched?.length ?? 0;
                      const sourcesSummary =
                        [
                          boardsCount > 0
                            ? `${boardsCount} board${boardsCount === 1 ? '' : 's'}`
                            : null,
                          portalsCount > 0
                            ? `${portalsCount} portal${portalsCount === 1 ? '' : 's'}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' + ') || '—';
                      const durationLabel =
                        typeof run.durationMs === 'number' && run.durationMs > 0
                          ? `${(run.durationMs / 1000).toFixed(1)}s`
                          : '—';

                      return (
                        <React.Fragment key={run.id}>
                          <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                            <td
                              style={{
                                padding: '0.45rem 0.5rem',
                                color: 'var(--text-primary)',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {new Date(run.createdAt).toLocaleString()}
                            </td>
                            <td
                              style={{
                                padding: '0.45rem 0.5rem',
                                color: 'var(--text-primary)',
                                fontWeight: 600,
                              }}
                            >
                              {typeLabel}
                            </td>
                            <td
                              style={{ padding: '0.45rem 0.5rem', color: 'var(--text-secondary)' }}
                            >
                              {run.triggerSource ?? 'manual'}
                            </td>
                            <td
                              style={{ padding: '0.45rem 0.5rem', color: 'var(--text-secondary)' }}
                            >
                              {sourcesSummary}
                            </td>
                            <td style={{ padding: '0.45rem 0.5rem', color: 'var(--text-primary)' }}>
                              {run.totalFound}
                            </td>
                            <td
                              style={{
                                padding: '0.45rem 0.5rem',
                                color: 'var(--text-primary)',
                                fontWeight: 600,
                              }}
                            >
                              {run.serverIngested}
                            </td>
                            <td
                              style={{ padding: '0.45rem 0.5rem', color: 'var(--text-secondary)' }}
                            >
                              {durationLabel}
                            </td>
                            <td
                              style={{
                                padding: '0.45rem 0.5rem',
                                color:
                                  run.errors.length > 0
                                    ? 'var(--color-red, #ef4444)'
                                    : 'var(--color-green, #10b981)',
                              }}
                            >
                              {run.errors.length > 0 ? `${run.errors.length} note/error` : 'OK'}
                            </td>
                            <td style={{ padding: '0.45rem 0.5rem' }}>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  setExpandedRunId(isExpanded ? null : run.id);
                                }}
                              >
                                {isExpanded ? 'Hide' : 'Inspect'}
                              </button>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr
                              style={{
                                borderBottom: '1px solid var(--border-subtle)',
                                background: 'var(--bg-input)',
                              }}
                            >
                              <td colSpan={9} style={{ padding: '0.85rem' }}>
                                <div
                                  style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '0.75rem',
                                  }}
                                >
                                  <div
                                    style={{
                                      display: 'flex',
                                      flexWrap: 'wrap',
                                      gap: '1rem',
                                      fontSize: '0.78rem',
                                      color: 'var(--text-secondary)',
                                    }}
                                  >
                                    <span>
                                      <strong>Run ID:</strong> {run.id}
                                    </span>
                                    <span>
                                      <strong>Terms:</strong>{' '}
                                      {run.termsSearched.length > 0
                                        ? run.termsSearched.join(', ')
                                        : '—'}
                                    </span>
                                    <span>
                                      <strong>Boards:</strong>{' '}
                                      {run.boardsSearched.length > 0
                                        ? run.boardsSearched.join(', ')
                                        : '—'}
                                    </span>
                                    <span>
                                      <strong>Portals:</strong>{' '}
                                      {run.portalsSearched && run.portalsSearched.length > 0
                                        ? run.portalsSearched.join(', ')
                                        : '—'}
                                    </span>
                                  </div>

                                  {run.errors.length > 0 && (
                                    <div>
                                      <div
                                        style={{
                                          fontSize: '0.75rem',
                                          fontWeight: 600,
                                          color: 'var(--text-primary)',
                                          marginBottom: '0.25rem',
                                        }}
                                      >
                                        Errors / Warnings
                                      </div>
                                      <ul
                                        style={{
                                          margin: 0,
                                          paddingLeft: '1.1rem',
                                          fontSize: '0.78rem',
                                          color: 'var(--text-secondary)',
                                        }}
                                      >
                                        {run.errors.map((errMsg, idx) => (
                                          <li key={idx}>{errMsg}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}

                                  {run.sampleDropped.length > 0 && (
                                    <div style={{ overflowX: 'auto' }}>
                                      <div
                                        style={{
                                          fontSize: '0.75rem',
                                          fontWeight: 600,
                                          color: 'var(--text-primary)',
                                          marginBottom: '0.25rem',
                                        }}
                                      >
                                        Dropped Sample ({run.sampleDropped.length})
                                      </div>
                                      <table
                                        style={{
                                          width: '100%',
                                          borderCollapse: 'collapse',
                                          fontSize: '0.75rem',
                                        }}
                                      >
                                        <thead>
                                          <tr
                                            style={{
                                              borderBottom: '1px solid var(--border-subtle)',
                                              color: 'var(--text-muted)',
                                              textAlign: 'left',
                                            }}
                                          >
                                            <th style={{ padding: '0.35rem 0.45rem' }}>Title</th>
                                            <th style={{ padding: '0.35rem 0.45rem' }}>Company</th>
                                            <th style={{ padding: '0.35rem 0.45rem' }}>Location</th>
                                            <th style={{ padding: '0.35rem 0.45rem' }}>Source</th>
                                            <th style={{ padding: '0.35rem 0.45rem' }}>
                                              Drop Reason
                                            </th>
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {run.sampleDropped.map((item, idx) => (
                                            <tr
                                              key={`${item.url}-${idx}`}
                                              style={{
                                                borderBottom: '1px solid var(--border-subtle)',
                                              }}
                                            >
                                              <td
                                                style={{
                                                  padding: '0.35rem 0.45rem',
                                                  color: 'var(--text-primary)',
                                                }}
                                              >
                                                {/^https?:\/\//i.test(item.url) ? (
                                                  <a
                                                    href={item.url}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    style={{
                                                      color: 'var(--text-primary)',
                                                      textDecoration: 'underline',
                                                    }}
                                                  >
                                                    {item.title || 'Untitled'}
                                                  </a>
                                                ) : (
                                                  item.title || 'Untitled'
                                                )}
                                              </td>
                                              <td
                                                style={{
                                                  padding: '0.35rem 0.45rem',
                                                  color: 'var(--text-secondary)',
                                                }}
                                              >
                                                {item.company || '—'}
                                              </td>
                                              <td
                                                style={{
                                                  padding: '0.35rem 0.45rem',
                                                  color: 'var(--text-secondary)',
                                                }}
                                              >
                                                {item.location || '—'}
                                              </td>
                                              <td
                                                style={{
                                                  padding: '0.35rem 0.45rem',
                                                  color: 'var(--text-secondary)',
                                                }}
                                              >
                                                {item.source || '—'}
                                              </td>
                                              <td
                                                style={{
                                                  padding: '0.35rem 0.45rem',
                                                  color: 'var(--text-muted)',
                                                }}
                                              >
                                                {item.dropReason}
                                              </td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}

                                  <div>
                                    <div
                                      style={{
                                        fontSize: '0.75rem',
                                        fontWeight: 600,
                                        color: 'var(--text-primary)',
                                        marginBottom: '0.25rem',
                                      }}
                                    >
                                      Full Response Payload
                                    </div>
                                    {run.responsePayload ? (
                                      <pre
                                        style={{
                                          margin: 0,
                                          padding: '0.6rem',
                                          borderRadius: 'var(--radius-sm, 6px)',
                                          border: '1px solid var(--border-subtle)',
                                          background: 'var(--bg-card)',
                                          color: 'var(--text-primary)',
                                          fontSize: '0.72rem',
                                          maxHeight: '260px',
                                          overflow: 'auto',
                                        }}
                                      >
                                        {JSON.stringify(run.responsePayload, null, 2)}
                                      </pre>
                                    ) : (
                                      <div
                                        style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}
                                      >
                                        Full response payload is retained for the latest 7 runs and
                                        pruned on older runs.
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Filter Controls */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.5rem',
            marginBottom: '1rem',
            borderBottom: '1px solid var(--border-subtle)',
            paddingBottom: '0.75rem',
          }}
        >
          <button
            onClick={() => setFilter('all')}
            className={`btn btn-sm ${filter === 'all' ? 'btn-primary' : 'btn-secondary'}`}
          >
            All Jobs ({jobs.length})
          </button>
          <button
            onClick={() => setFilter('unscored')}
            className={`btn btn-sm ${filter === 'unscored' ? 'btn-primary' : 'btn-secondary'}`}
          >
            Unscored ({stats.unscored})
          </button>
          <button
            onClick={() => setFilter('scored')}
            className={`btn btn-sm ${filter === 'scored' ? 'btn-primary' : 'btn-secondary'}`}
          >
            Scored ({stats.scored})
          </button>
          <button
            onClick={() => setFilter('tailored')}
            className={`btn btn-sm ${filter === 'tailored' ? 'btn-primary' : 'btn-secondary'}`}
          >
            Tailored ({stats.tailored})
          </button>
          <button
            onClick={() => setFilter('invalid')}
            className={`btn btn-sm ${filter === 'invalid' ? 'btn-primary' : 'btn-secondary'}`}
          >
            🚫 Invalid / Noise
          </button>
        </div>

        {/* Jobs Pipeline Queue Table */}
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              textAlign: 'left',
              fontSize: '0.875rem',
            }}
          >
            <thead>
              <tr
                style={{
                  background: 'rgba(255,255,255,0.03)',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <th
                  onClick={() => handleSortHeader('title')}
                  style={{
                    padding: '0.85rem 1rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                  title="Click to sort by Title"
                >
                  Job Title & Company {renderSortIndicator('title')}
                </th>
                <th
                  onClick={() => handleSortHeader('source')}
                  style={{
                    padding: '0.85rem 1rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                  title="Click to sort by Source"
                >
                  Portal Source {renderSortIndicator('source')}
                </th>
                <th
                  onClick={() => handleSortHeader('has_description')}
                  style={{
                    padding: '0.85rem 1rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                  title="Click to sort by JD Status"
                >
                  JD Status {renderSortIndicator('has_description')}
                </th>
                <th
                  onClick={() => handleSortHeader('fit_score')}
                  style={{
                    padding: '0.85rem 1rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                  title="Click to sort by Fit Score"
                >
                  Fit Score {renderSortIndicator('fit_score')}
                </th>
                <th
                  onClick={() => handleSortHeader('status')}
                  style={{
                    padding: '0.85rem 1rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                  title="Click to sort by Pipeline Stage"
                >
                  Pipeline Stage {renderSortIndicator('status')}
                </th>
                <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'right' }}>
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {sortedJobs.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}
                  >
                    No jobs found in this pipeline filter.
                  </td>
                </tr>
              ) : (
                sortedJobs.map((j) => {
                  const targetJobId = j.job_id || j.id;
                  const isSanitizing = sanitizingId === targetJobId;
                  const isInvalid = j.status === 'invalid_job';

                  return (
                    <tr
                      key={j.id}
                      style={{
                        borderBottom: '1px solid var(--border-subtle)',
                        transition: 'background 0.15s',
                        background: isInvalid ? 'rgba(239, 68, 68, 0.04)' : undefined,
                      }}
                    >
                      <td style={{ padding: '0.85rem 1rem' }}>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                          {j.title}
                        </div>
                        <div style={{ fontSize: '0.775rem', color: 'var(--text-secondary)' }}>
                          {j.company} {j.location ? `• ${j.location}` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '0.85rem 1rem' }}>
                        <span className="badge badge-indigo">{j.source}</span>
                      </td>
                      <td style={{ padding: '0.85rem 1rem' }}>
                        {j.has_description ? (
                          <span
                            style={{ color: 'var(--color-green, #10b981)', fontSize: '0.8rem' }}
                          >
                            ✓ Complete JD
                          </span>
                        ) : (
                          <span style={{ color: 'var(--color-red, #ef4444)', fontSize: '0.8rem' }}>
                            ✗ Empty JD
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '0.85rem 1rem' }}>
                        {j.fit_score !== null && j.fit_score !== undefined ? (
                          <span
                            className={`score-badge ${j.fit_score >= 75 ? 'score-high' : j.fit_score >= 50 ? 'score-medium' : 'score-low'}`}
                            style={{ fontSize: '0.8rem', padding: '0.25rem 0.5rem' }}
                          >
                            {j.fit_score}%
                          </span>
                        ) : (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                            {isInvalid ? 'N/A' : 'Pending'}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '0.85rem 1rem' }}>
                        <span
                          className={`badge ${
                            isInvalid
                              ? 'badge-secondary'
                              : j.status === 'tailored'
                                ? 'badge-purple'
                                : j.status === 'new'
                                  ? 'badge-blue'
                                  : 'badge-secondary'
                          }`}
                          style={
                            isInvalid
                              ? { border: '1px solid rgba(239, 68, 68, 0.4)', color: '#fca5a5' }
                              : undefined
                          }
                        >
                          {isInvalid ? '🚫 invalid_job' : j.status}
                        </span>
                      </td>
                      <td style={{ padding: '0.85rem 1rem', textAlign: 'right' }}>
                        <div
                          style={{
                            display: 'flex',
                            gap: '0.4rem',
                            justifyContent: 'flex-end',
                            alignItems: 'center',
                          }}
                        >
                          <button
                            onClick={() => handleSanitizeJob(j)}
                            disabled={isSanitizing}
                            className="btn btn-secondary btn-sm"
                            style={{
                              fontSize: '0.75rem',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.25rem',
                              borderColor: 'rgba(99, 102, 241, 0.3)',
                            }}
                            title="Fetch full URL & sanitize title/description with AI"
                          >
                            {isSanitizing ? '⏳ Cleaning...' : '✨ AI Sanitize'}
                          </button>

                          {onSelectJob && (
                            <button
                              onClick={() => onSelectJob(targetJobId)}
                              className="btn btn-secondary btn-sm"
                              style={{ fontSize: '0.75rem' }}
                            >
                              Details →
                            </button>
                          )}
                          <button
                            onClick={async () => {
                              if (window.confirm(`Delete "${j.title}" from database?`)) {
                                try {
                                  await api.deleteJob(targetJobId);
                                  fetchPipelineData();
                                } catch (err: any) {
                                  alert(`Failed to delete: ${err.message}`);
                                }
                              }
                            }}
                            className="btn btn-secondary btn-sm"
                            style={{ fontSize: '0.75rem', color: 'var(--color-red, #ef4444)' }}
                            title="Delete from DB"
                          >
                            🗑️
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </ErrorBoundary>
  );
};
