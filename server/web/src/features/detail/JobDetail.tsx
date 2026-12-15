import React, { useState, useEffect, useRef } from 'react';
import { ApplicationSubmission, Job, JobStatus } from '../../types/job';
import { api } from '../../api/client';
import { getScoreCategory, parseFitNotes } from '../filters/filterUtils';
import { TailorButton } from '../tailor/TailorButton';
import { ArtifactViewer } from '../artifacts/ArtifactViewer';
import { ResumeDiffView } from '../diff/ResumeDiffView';
import { CopilotView } from '../copilot/CopilotView';
import { StatusPill } from './StatusPill';
import { Popover } from '../../components/Popover';
import { getNextAction } from '../../lib/jobStages';
import {
  ExternalLink,
  Sparkles,
  RefreshCw,
  Trash2,
  CheckCircle2,
  ArrowRight,
  MoreHorizontal,
  MapPin,
  Check,
  X,
  FileText,
  Layers,
  Edit3,
  Save,
  AlertTriangle,
  Zap,
  Link2,
  Compass,
  Globe,
  Calendar,
  Cpu,
  Copy,
} from 'lucide-react';

export interface JobDetailProps {
  job: Job | null;
  threshold?: number;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars, no-unused-vars
  onStatusChange: (jobId: string, newStatus: JobStatus) => void | Promise<void>;
  onJobUpdated: (updatedJob: Job) => void;
  onDeleteJob?: (jobId: string) => void;
  /** Called after a successful delete (e.g. modal shell closes itself). */
  onClose?: () => void;
}

/** Return a browser-safe external link, or a non-navigating fallback. */
function safeHref(url?: string | null): string {
  if (!url || typeof url !== 'string') return '#';
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // Invalid URLs use the non-navigating fallback.
  }
  return '#';
}

function getCaptureChannelInfo(source?: string) {
  const s = (source || '').toLowerCase().trim();
  if (!s || s === 'unknown') {
    return {
      channel: 'Unspecified Origin',
      adapter: 'Not recorded',
      description: 'Capture channel and provider were not recorded for this job.',
    };
  }
  if (s === 'manual') {
    return {
      channel: 'Manual Entry',
      adapter: 'Direct User Entry',
      description: 'Manually added or pasted via JobFoundry web dashboard.',
    };
  }
  if (s === 'direct') {
    return {
      channel: 'Companion Relay Task',
      adapter: 'Internal Queue Relay',
      description: 'Fetched via background browser companion worker.',
    };
  }
  if (s === 'web') {
    return {
      channel: 'Web / DOM Fallback Capture',
      adapter: 'Generic Web Adapter',
      description: 'Captured via browser extension DOM parser or generic webpage.',
    };
  }

  // Known ATS providers handled by browser extension
  const atsAdapters: Record<string, string> = {
    greenhouse: 'Greenhouse ATS Adapter',
    lever: 'Lever ATS Adapter',
    ashby: 'Ashby ATS Adapter',
    workday: 'Workday ATS Adapter',
  };
  if (atsAdapters[s]) {
    return {
      channel: 'Browser Extension ATS Extractor',
      adapter: atsAdapters[s],
      description: `Zero-token extraction via public ATS endpoint or JSON-LD (${s}).`,
    };
  }

  // Known Job Boards handled by browser extension
  const boardAdapters: Record<string, string> = {
    linkedin: 'LinkedIn Connector',
    indeed: 'Indeed Connector',
    glassdoor: 'Glassdoor Connector',
    naukri: 'Naukri Connector',
    ziprecruiter: 'ZipRecruiter Connector',
    google: 'Google Jobs Connector',
    hiringcafe: 'HiringCafe Connector',
    adzuna: 'Adzuna Connector',
  };
  if (boardAdapters[s]) {
    return {
      channel: 'Browser Extension Job Board Extractor',
      adapter: boardAdapters[s],
      description: `Structured extraction from job board listing (${s}).`,
    };
  }

  const formatted = s.charAt(0).toUpperCase() + s.slice(1);
  return {
    channel: 'External Import / API',
    adapter: `${formatted} Source`,
    description: `Imported via external source or API (${s}).`,
  };
}

function getHostName(urlStr?: string | null): string {
  if (!urlStr) return '';
  try {
    return new URL(urlStr).hostname;
  } catch {
    return urlStr;
  }
}

/**
 * Single job-detail implementation shared by every surface (split-workbench
 * pane, /jobs/:id modal, ...). All feature logic lives here exactly once —
 * add rescore/decant/sanitize/tailor/status affordances here, not in shells.
 */
export const JobDetail: React.FC<JobDetailProps> = ({
  job,
  threshold = 75,
  onStatusChange,
  onJobUpdated,
  onDeleteJob,
  onClose,
}) => {
  const currentJobIdRef = useRef<string | undefined>(job?.id);
  currentJobIdRef.current = job?.id;

  const [activeTab, setActiveTab] = useState<'fit' | 'diff' | 'notes' | 'copilot'>('fit');
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState(job?.description || '');
  const [savingDesc, setSavingDesc] = useState(false);
  const [decanting, setDecanting] = useState(false);
  const [sanitizing, setSanitizing] = useState(false);
  const [sanitizeSuccess, setSanitizeSuccess] = useState<string | null>(null);
  const [descError, setDescError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [rescoring, setRescoring] = useState(false);
  const [rescoreSuccess, setRescoreSuccess] = useState<string | null>(null);
  const [rescoreError, setRescoreError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [loadedApplication, setLoadedApplication] = useState<ApplicationSubmission | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadedApplication(null);
    if (!job?.id || job.application || job.status !== 'applied') return;
    if (typeof api.getApplication !== 'function') return;
    api
      .getApplication(job.id)
      .then((app) => {
        if (!cancelled) setLoadedApplication(app);
      })
      .catch(() => {
        // Non-fatal if application record is unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [job?.id, job?.status, job?.application]);

  const displayApplication = job?.application ?? loadedApplication;

  const provenance = getCaptureChannelInfo(job?.source);

  const handleCopyUrl = async () => {
    if (!job?.url) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(job.url);
      } else {
        const ta = document.createElement('textarea');
        ta.value = job.url;
        document.body.appendChild(ta);
        try {
          ta.select();
          if (!document.execCommand('copy')) throw new Error('Copy command failed');
        } finally {
          if (document.body.contains(ta)) {
            document.body.removeChild(ta);
          }
        }
      }
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch (err) {
      console.warn('Unable to copy job URL', err);
    }
  };

  // Resume diff states
  const [originalResume, setOriginalResume] = useState<Record<string, any>>({});
  const [tailoredResume, setTailoredResume] = useState<Record<string, any>>({});
  const [loadingDiff, setLoadingDiff] = useState(false);

  // Notes state (stored in localStorage keyed by job.id for persistence)
  const [userNotes, setUserNotes] = useState<string>('');

  useEffect(() => {
    if (job) {
      setDescDraft(job.description || '');
      setEditingDesc(false);
      setDescError(null);
      setSanitizeSuccess(null);
      setRescoreError(null);
      setRescoreSuccess(null);
      const savedNotes = localStorage.getItem(`jf_notes_${job.id}`) || '';
      setUserNotes(savedNotes);
    }
  }, [job?.id]);

  // Reset activeTab if job is not tailored (either switched job or status changed)
  useEffect(() => {
    if (activeTab === 'diff' && job && job.status !== 'tailored' && !job.tailored_resume_id) {
      setActiveTab('fit');
    }
  }, [activeTab, job?.id, job?.status, job?.tailored_resume_id]);

  useEffect(() => {
    let active = true;
    if (job && (job.status === 'tailored' || job.tailored_resume_id)) {
      setLoadingDiff(true);
      Promise.all([
        api.getActiveResume().catch(() => null),
        api.getTailoredResume(job.id).catch(() => null),
      ])
        .then(([master, tailored]) => {
          if (!active) return;
          if (master?.resume) setOriginalResume(master.resume);
          if (tailored) setTailoredResume(tailored);
        })
        .finally(() => {
          if (active) setLoadingDiff(false);
        });
    } else {
      setOriginalResume({});
      setTailoredResume({});
    }
    return () => {
      active = false;
    };
  }, [job?.id, job?.status, job?.tailored_resume_id]);

  const handleSaveNotes = (val: string) => {
    setUserNotes(val);
    if (job) {
      localStorage.setItem(`jf_notes_${job.id}`, val);
    }
  };

  const handleSaveDescription = async () => {
    if (!job) return;
    const targetJobId = job.id;
    setSavingDesc(true);
    setDescError(null);
    try {
      const updated = await api.updateJobDescription(targetJobId, descDraft);
      if (currentJobIdRef.current === targetJobId) {
        onJobUpdated(updated);
        setEditingDesc(false);
      } else {
        onJobUpdated(updated);
      }
    } catch (err: any) {
      if (currentJobIdRef.current === targetJobId) {
        setDescError(err.message || 'Failed to save description');
      }
    } finally {
      setSavingDesc(false);
    }
  };

  const handleDecantFromUrl = async () => {
    if (!job) return;
    const targetJobId = job.id;
    setDecanting(true);
    setDescError(null);
    try {
      const res = await api.decantJob(targetJobId);
      if (currentJobIdRef.current === targetJobId) {
        if (res.ok && res.description) {
          setDescDraft(res.description);
          onJobUpdated(res.job);
          setEditingDesc(false);
        } else {
          setDescError('Could not extract job description from URL');
        }
      } else if (res.ok && res.job) {
        onJobUpdated(res.job);
      }
    } catch (err: any) {
      if (currentJobIdRef.current === targetJobId) {
        setDescError(err.message || 'Auto-decant failed');
      }
    } finally {
      setDecanting(false);
    }
  };

  const handleSanitize = async () => {
    if (!job) return;
    const targetJobId = job.id;
    setSanitizing(true);
    setDescError(null);
    setSanitizeSuccess(null);
    try {
      const res = await api.sanitizeJob(targetJobId, { refetch: true });
      if (currentJobIdRef.current === targetJobId) {
        if (res.ok && res.job) {
          onJobUpdated(res.job);
          setDescDraft(res.job.description || '');
          setSanitizeSuccess('Job title, company, and description sanitized with AI!');
          setTimeout(() => {
            if (currentJobIdRef.current === targetJobId) {
              setSanitizeSuccess(null);
            }
          }, 4000);
        }
      } else if (res.ok && res.job) {
        onJobUpdated(res.job);
      }
    } catch (err: any) {
      if (currentJobIdRef.current === targetJobId) {
        setDescError(err.message || 'AI sanitization failed');
      }
    } finally {
      setSanitizing(false);
    }
  };

  const handleRescore = async () => {
    if (!job || rescoring) return;
    const targetJobId = job.id;
    setRescoring(true);
    setRescoreError(null);
    setRescoreSuccess(null);
    try {
      const res = await api.rescoreJob(targetJobId);
      if (currentJobIdRef.current === targetJobId) {
        if (res.ok && res.job) {
          onJobUpdated(res.job);
          setRescoreSuccess('Re-scoring queued — the fit score updates shortly.');
          setTimeout(() => {
            if (currentJobIdRef.current === targetJobId) {
              setRescoreSuccess(null);
            }
          }, 4000);
        }
      } else if (res.ok && res.job) {
        onJobUpdated(res.job);
      }
    } catch (err: any) {
      if (currentJobIdRef.current === targetJobId) {
        setRescoreError(err.message || 'Fit re-scoring failed');
      }
    } finally {
      setRescoring(false);
    }
  };

  const handleCopyLink = async () => {
    if (!job) return;
    const targetJobId = job.id;
    const url = `${window.location.origin}/jobs/${targetJobId}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        throw new Error('clipboard API unavailable');
      }
    } catch {
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    if (currentJobIdRef.current === targetJobId) {
      setCopiedLink(true);
      setTimeout(() => {
        if (currentJobIdRef.current === targetJobId) {
          setCopiedLink(false);
        }
      }, 2000);
    }
  };

  const handleDelete = async () => {
    if (!job || !onDeleteJob) return;
    if (window.confirm(`Delete "${job.title}" at ${job.company} from the database?`)) {
      setDeleting(true);
      try {
        await api.deleteJob(job.id);
        onDeleteJob(job.id);
        onClose?.();
      } catch (err: any) {
        alert(err.message || 'Failed to delete job');
      } finally {
        setDeleting(false);
      }
    }
  };

  if (!job) {
    return (
      <div className="triage-workbench">
        <div className="triage-empty-workbench">
          <Layers size={40} style={{ opacity: 0.3, marginBottom: '1rem' }} />
          <h3 style={{ fontSize: '1.1rem', color: 'var(--text-primary)', marginBottom: '0.5rem' }}>
            No Job Selected
          </h3>
          <p style={{ fontSize: '0.875rem', maxWidth: '300px' }}>
            Click any job in the list or press <span className="kbd-pill">J</span> /{' '}
            <span className="kbd-pill">K</span> to triage.
          </p>
        </div>
      </div>
    );
  }

  const fitNotes = parseFitNotes(job.fit_notes);

  const scoreCat = getScoreCategory(job.fit_score, threshold);
  const isTailored = job.status === 'tailored' || Boolean(job.tailored_resume_id);
  const missingDescription = !job.description || job.description.trim().length < 50;
  const primaryAction = getNextAction(job.status);

  return (
    <div className="triage-workbench">
      {/* Header */}
      <div className="triage-workbench-header">
        <div className="triage-workbench-title-area">
          <h2
            style={{
              fontSize: '1.25rem',
              fontWeight: 700,
              marginBottom: '0.25rem',
              color: 'var(--text-primary)',
            }}
          >
            {job.title}
          </h2>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.65rem',
              fontSize: '0.85rem',
              color: 'var(--text-secondary)',
              flexWrap: 'wrap',
            }}
          >
            <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{job.company}</span>
            {job.location && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.2rem' }}>
                <MapPin size={12} /> {job.location}
              </span>
            )}
            <span className="badge badge-indigo">{job.source}</span>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              Ingested {new Date(job.created_at).toLocaleDateString()}
            </span>
            <StatusPill
              status={job.status}
              onChange={(next) => {
                void onStatusChange(job.id, next);
              }}
            />
          </div>
        </div>

        {/* Top Header Actions */}
        <div className="triage-workbench-actions">
          {primaryAction && (
            <button
              type="button"
              onClick={() => {
                if (primaryAction.kind === 'status') {
                  void onStatusChange(job.id, primaryAction.to);
                }
              }}
              className="btn btn-primary btn-sm stage-primary-action"
              title={primaryAction.title}
            >
              {primaryAction.kind === 'status' && primaryAction.to === 'applied' ? (
                <CheckCircle2 size={14} />
              ) : (
                <ArrowRight size={14} />
              )}
              {primaryAction.label}
            </button>
          )}

          <a
            href={safeHref(job.url)}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
            title="Open the original posting in a new tab (press O)"
          >
            <ExternalLink size={13} /> Open Posting
          </a>

          <TailorButton job={job} onTailored={onJobUpdated} />

          <Popover
            open={overflowOpen}
            onClose={() => {
              setOverflowOpen(false);
            }}
            align="end"
            className="job-overflow"
            trigger={
              <button
                type="button"
                onClick={() => {
                  setOverflowOpen((value) => !value);
                }}
                className="btn btn-secondary btn-sm btn-icon-only"
                aria-haspopup="menu"
                aria-expanded={overflowOpen}
                aria-label="More job actions"
                title="More actions"
              >
                <MoreHorizontal size={15} />
              </button>
            }
          >
            <div className="job-overflow-menu" role="menu" aria-label="More job actions">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOverflowOpen(false);
                  void handleRescore();
                }}
                disabled={rescoring}
              >
                <RefreshCw size={13} className={rescoring ? 'animate-spin' : ''} />
                {rescoring ? 'Scoring...' : 'Re-score'}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void handleCopyLink();
                }}
              >
                <Link2 size={13} />
                {copiedLink ? 'Copied' : 'Copy Link'}
              </button>
              {onDeleteJob && (
                <>
                  <div className="job-overflow-separator" aria-hidden="true" />
                  <button
                    type="button"
                    role="menuitem"
                    className="is-danger"
                    onClick={() => {
                      setOverflowOpen(false);
                      void handleDelete();
                    }}
                    disabled={deleting}
                  >
                    <Trash2 size={13} />
                    Delete job
                  </button>
                </>
              )}
            </div>
          </Popover>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="btn btn-secondary btn-sm btn-icon-only"
              aria-label="Close job details"
              title="Close job details"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="triage-workbench-tabs">
        <button
          onClick={() => setActiveTab('fit')}
          className={`triage-tab-btn ${activeTab === 'fit' ? 'active' : ''}`}
        >
          <Layers size={14} /> Fit & Description
        </button>
        {isTailored && (
          <button
            onClick={() => setActiveTab('diff')}
            className={`triage-tab-btn ${activeTab === 'diff' ? 'active' : ''}`}
          >
            <FileText size={14} /> Tailored Resume & Diff
          </button>
        )}
        <button
          onClick={() => setActiveTab('notes')}
          className={`triage-tab-btn ${activeTab === 'notes' ? 'active' : ''}`}
        >
          <Edit3 size={14} /> Notes & Prep
        </button>
        <button
          onClick={() => setActiveTab('copilot')}
          className={`triage-tab-btn ${activeTab === 'copilot' ? 'active' : ''}`}
        >
          <Zap size={14} /> Copilot
        </button>
      </div>

      {/* Body */}
      <div className="triage-workbench-body">
        {displayApplication && (
          <div
            className="card"
            style={{
              padding: '0.75rem 1rem',
              marginBottom: '1rem',
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-card)',
              color: 'var(--text-primary)',
            }}
          >
            <div
              style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}
            >
              <strong>Application Confirmed</strong>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                {new Date(displayApplication.confirmed_at).toLocaleDateString()}
              </span>
              {(displayApplication.cv_label || displayApplication.cv_version) && (
                <span className="badge badge-indigo">
                  CV: {displayApplication.cv_label || displayApplication.cv_version}
                </span>
              )}
              {displayApplication.follow_up_at && (
                <span className="badge badge-amber">
                  Follow up: {new Date(displayApplication.follow_up_at).toLocaleDateString()}
                </span>
              )}
            </div>
            {displayApplication.answers?.length > 0 && (
              <details style={{ marginTop: '0.5rem' }}>
                <summary
                  style={{ cursor: 'pointer', fontSize: '0.8rem', color: 'var(--text-secondary)' }}
                >
                  Saved answer snapshot (
                  {displayApplication.answers.filter((a) => a.status === 'submitted').length}{' '}
                  submitted, {displayApplication.answers.filter((a) => a.status === 'draft').length}{' '}
                  draft)
                </summary>
                <ul style={{ marginTop: '0.5rem', paddingLeft: '1.1rem', fontSize: '0.8rem' }}>
                  {displayApplication.answers.map((item, idx) => (
                    <li key={idx} style={{ marginBottom: '0.35rem' }}>
                      <strong>{item.question}</strong> ({item.status}): {item.answer}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
        {sanitizeSuccess && (
          <div
            style={{
              padding: '0.65rem 1rem',
              marginBottom: '1rem',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--color-green-bg)',
              color: 'var(--color-green)',
              border: '1px solid var(--color-green)',
              fontSize: '0.825rem',
            }}
          >
            {sanitizeSuccess}
          </div>
        )}

        {descError && (
          <div
            style={{
              padding: '0.65rem 1rem',
              marginBottom: '1rem',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--color-red-bg)',
              color: 'var(--color-red)',
              border: '1px solid var(--color-red)',
              fontSize: '0.825rem',
            }}
          >
            {descError}
          </div>
        )}

        {/* Persistent Tailored Documents & Export Toolbar */}
        {isTailored && <ArtifactViewer key={job.id} jobId={job.id} job={job} />}

        {activeTab === 'fit' && (
          <div>
            {/* Fit Evaluation Box */}
            <div
              style={{
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                padding: '1.25rem',
                marginBottom: '1.5rem',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '0.75rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <h3
                    style={{
                      fontSize: '0.95rem',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      margin: 0,
                    }}
                  >
                    Fit Screener Evaluation
                  </h3>
                  <button
                    onClick={handleRescore}
                    disabled={rescoring}
                    className="btn btn-secondary btn-sm"
                    style={{
                      padding: '0.2rem 0.5rem',
                      fontSize: '0.75rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.3rem',
                    }}
                    title="Re-calculate AI fit score"
                  >
                    <RefreshCw size={11} className={rescoring ? 'animate-spin' : ''} />
                    {rescoring ? 'Scoring...' : 'Re-calculate'}
                  </button>
                </div>
                {job.fit_score !== null && job.fit_score !== undefined ? (
                  <span
                    className={`score-badge score-${scoreCat}`}
                    style={{ fontSize: '0.85rem', padding: '0.2rem 0.6rem' }}
                  >
                    Match: {job.fit_score}%
                  </span>
                ) : (
                  <span className="score-badge score-unscored">Unscored</span>
                )}
              </div>

              {rescoreSuccess && (
                <div
                  style={{
                    padding: '0.5rem 0.8rem',
                    marginBottom: '0.75rem',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--color-green-bg)',
                    color: 'var(--color-green)',
                    border: '1px solid var(--color-green)',
                    fontSize: '0.8rem',
                  }}
                >
                  ✓ {rescoreSuccess}
                </div>
              )}

              {rescoreError && (
                <div
                  style={{
                    padding: '0.5rem 0.8rem',
                    marginBottom: '0.75rem',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--color-red-bg)',
                    color: 'var(--color-red)',
                    border: '1px solid var(--color-red)',
                    fontSize: '0.8rem',
                  }}
                >
                  ⚠️ {rescoreError}
                </div>
              )}

              {fitNotes.error || job.status === 'score_failed' ? (
                <div
                  className="error-banner"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.6rem',
                    padding: '0.65rem 0.8rem',
                    borderRadius: '8px',
                    border: '1px solid var(--danger-border, rgba(229,72,77,0.35))',
                    background: 'var(--danger-bg, rgba(229,72,77,0.08))',
                    fontSize: '0.85rem',
                    color: 'var(--color-danger, #e5484d)',
                    marginTop: '0.35rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem' }}>
                    <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
                    <span style={{ wordBreak: 'break-word', flex: 1 }}>
                      {fitNotes.error ||
                        'No API key configured — go to Settings to add your LLM key.'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      onClick={handleRescore}
                      disabled={rescoring}
                      className="btn btn-secondary btn-sm"
                      style={{
                        padding: '0.25rem 0.6rem',
                        fontSize: '0.75rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                      }}
                      title="Retry fit scoring"
                    >
                      <RefreshCw size={12} className={rescoring ? 'animate-spin' : ''} />
                      {rescoring ? 'Retrying...' : 'Retry Scoring'}
                    </button>
                  </div>
                </div>
              ) : null}

              {fitNotes.reasoning ? (
                <p
                  style={{ fontSize: '0.875rem', color: 'var(--text-secondary)', lineHeight: 1.55 }}
                >
                  {fitNotes.reasoning}
                </p>
              ) : (
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                  No fit reasoning available yet. Ensure the scorer daemon is running.
                </p>
              )}

              {/* Matching Skills */}
              {fitNotes.matching_skills && fitNotes.matching_skills.length > 0 && (
                <div style={{ marginTop: '0.85rem' }}>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      color: 'var(--color-green)',
                      fontWeight: 600,
                      marginBottom: '0.35rem',
                    }}
                  >
                    Matching Skills ({fitNotes.matching_skills.length})
                  </div>
                  <div className="skills-container">
                    {fitNotes.matching_skills.map((s, idx) => (
                      <span
                        key={idx}
                        className="skill-chip skill-matching"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                      >
                        <Check size={11} /> {s}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Missing Skills */}
              {fitNotes.missing_skills && fitNotes.missing_skills.length > 0 && (
                <div style={{ marginTop: '0.85rem' }}>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      color: 'var(--color-amber)',
                      fontWeight: 600,
                      marginBottom: '0.35rem',
                    }}
                  >
                    Gaps / Missing Skills ({fitNotes.missing_skills.length})
                  </div>
                  <div className="skills-container">
                    {fitNotes.missing_skills.map((s, idx) => (
                      <span
                        key={idx}
                        className="skill-chip skill-missing"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                      >
                        <X size={11} /> {s}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Job Provenance & Pipeline Origin Section */}
            <div
              style={{
                background: 'rgba(255, 255, 255, 0.02)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                padding: '1rem 1.25rem',
                marginBottom: '1.5rem',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '0.75rem',
                  borderBottom: '1px solid var(--border-subtle)',
                  paddingBottom: '0.5rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Compass size={16} style={{ color: 'var(--color-blue, #3b82f6)' }} />
                  <h3
                    style={{
                      fontSize: '0.9rem',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      margin: 0,
                    }}
                  >
                    Job Provenance & Pipeline Origin
                  </h3>
                </div>
                <span className="badge badge-indigo" style={{ fontSize: '0.7rem' }}>
                  {provenance.adapter}
                </span>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: '0.85rem',
                  fontSize: '0.8rem',
                }}
              >
                <div>
                  <div
                    style={{
                      color: 'var(--text-muted)',
                      marginBottom: '0.2rem',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.3rem',
                    }}
                  >
                    <Cpu size={13} /> Capture Method
                  </div>
                  <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
                    {provenance.channel}
                  </div>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      color: 'var(--text-muted)',
                      marginTop: '0.15rem',
                    }}
                  >
                    {provenance.description}
                  </div>
                </div>

                <div>
                  <div
                    style={{
                      color: 'var(--text-muted)',
                      marginBottom: '0.2rem',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.3rem',
                    }}
                  >
                    <Globe size={13} /> Original Source URL
                  </div>
                  {job.url ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <a
                        href={safeHref(job.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          color: 'var(--accent-primary, #6366f1)',
                          textDecoration: 'none',
                          fontWeight: 500,
                          wordBreak: 'break-all',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                        }}
                        title={job.url}
                      >
                        {getHostName(job.url)} <ExternalLink size={12} />
                      </a>
                      <button
                        type="button"
                        onClick={handleCopyUrl}
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.15rem 0.4rem', fontSize: '0.7rem' }}
                        title="Copy full origin URL"
                      >
                        {copiedUrl ? <Check size={11} /> : <Copy size={11} />}
                        {copiedUrl ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  ) : (
                    <span style={{ color: 'var(--text-muted)' }}>No URL recorded</span>
                  )}
                </div>

                <div>
                  <div
                    style={{
                      color: 'var(--text-muted)',
                      marginBottom: '0.2rem',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.3rem',
                    }}
                  >
                    <Calendar size={13} /> Pipeline Timestamps
                  </div>
                  <div style={{ color: 'var(--text-primary)' }}>
                    <strong>Ingested:</strong> {new Date(job.created_at).toLocaleString()}
                  </div>
                  {job.posted_at && (
                    <div style={{ color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                      <strong>Posted:</strong> {new Date(job.posted_at).toLocaleDateString()}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Job Description Section */}
            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '0.65rem',
                }}
              >
                <h3 style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                  Job Description
                </h3>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  {editingDesc ? (
                    <>
                      <button
                        onClick={handleSaveDescription}
                        disabled={savingDesc}
                        className="btn btn-primary btn-sm"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                          fontSize: '0.775rem',
                        }}
                      >
                        <Save size={12} /> {savingDesc ? 'Saving...' : 'Save'}
                      </button>
                      <button
                        onClick={() => {
                          setEditingDesc(false);
                          setDescDraft(job.description || '');
                        }}
                        className="btn btn-secondary btn-sm"
                        style={{ fontSize: '0.775rem' }}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => setEditingDesc(true)}
                        className="btn btn-secondary btn-sm"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                          fontSize: '0.775rem',
                        }}
                      >
                        <Edit3 size={12} /> Edit
                      </button>
                      <button
                        onClick={handleDecantFromUrl}
                        disabled={decanting || !job.url}
                        className="btn btn-secondary btn-sm"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                          fontSize: '0.775rem',
                        }}
                        title="Re-fetch and extract full description from posting URL"
                      >
                        <RefreshCw size={12} className={decanting ? 'animate-spin' : ''} />
                        {decanting ? 'Decanting...' : 'Decant URL'}
                      </button>
                      <button
                        onClick={handleSanitize}
                        disabled={sanitizing}
                        className="btn btn-secondary btn-sm"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                          fontSize: '0.775rem',
                        }}
                        title="Clean job title, company name, and description with AI"
                      >
                        <Sparkles size={12} />
                        {sanitizing ? 'Sanitizing...' : 'AI Sanitize'}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {!editingDesc && missingDescription && (
                <div
                  style={{
                    background: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.3)',
                    borderRadius: 'var(--radius-md)',
                    padding: '0.75rem 1rem',
                    fontSize: '0.85rem',
                    color: 'var(--color-yellow, #f59e0b)',
                    marginBottom: '0.75rem',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span>⚠️ Missing full job description text.</span>
                  <button
                    onClick={handleDecantFromUrl}
                    disabled={decanting || !job.url}
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.75rem' }}
                  >
                    {decanting ? 'Extracting...' : 'Auto-Decant Now'}
                  </button>
                </div>
              )}

              {editingDesc ? (
                <textarea
                  value={descDraft}
                  onChange={(e) => setDescDraft(e.target.value)}
                  className="input-text"
                  rows={14}
                  style={{
                    width: '100%',
                    fontFamily: 'inherit',
                    fontSize: '0.85rem',
                    lineHeight: 1.6,
                  }}
                />
              ) : (
                <div
                  style={{
                    background: 'rgba(0,0,0,0.25)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-md)',
                    padding: '1.25rem',
                    fontSize: '0.85rem',
                    lineHeight: 1.65,
                    color: 'var(--text-secondary)',
                    whiteSpace: 'pre-wrap',
                    maxHeight: '480px',
                    overflowY: 'auto',
                  }}
                >
                  {job.description || (
                    <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>
                      No full description stored. Click "Decant URL" above to extract from web page.
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'diff' && (
          <div>
            {loadingDiff ? (
              <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                Loading tailored resume diff...
              </div>
            ) : (
              <div>
                <ResumeDiffView originalResume={originalResume} tailoredResume={tailoredResume} />
              </div>
            )}
          </div>
        )}

        {activeTab === 'notes' && (
          <div>
            <div style={{ marginBottom: '1rem' }}>
              <h3
                style={{
                  fontSize: '0.95rem',
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                  marginBottom: '0.35rem',
                }}
              >
                Interview & Application Notes
              </h3>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                Jot down recruiter names, interview discussion questions, salary notes, or follow-up
                tasks. Persisted locally.
              </p>
            </div>
            <textarea
              value={userNotes}
              onChange={(e) => handleSaveNotes(e.target.value)}
              placeholder="e.g. Recruiter Sarah reached out via LinkedIn. First round technical screening on Tuesday at 2 PM..."
              className="input-text"
              rows={12}
              style={{
                width: '100%',
                fontFamily: 'inherit',
                fontSize: '0.85rem',
                lineHeight: 1.6,
                background: 'rgba(0,0,0,0.25)',
              }}
            />
          </div>
        )}

        {activeTab === 'copilot' && (
          <CopilotView jobId={job.id} jobTitle={job.title} company={job.company} />
        )}
      </div>
    </div>
  );
};
