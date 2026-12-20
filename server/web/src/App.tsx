import { DashboardHeader } from './components/DashboardHeader';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  NavLink,
  useNavigate,
  useParams,
  useLocation,
} from 'react-router-dom';
import { Job, JobStatus } from './types/job';
import { api } from './api/client';
import { loadSettings, saveSettings, AppSettings } from './lib/auth';
import { AuthProvider, useAuth } from './context/AuthContext';
import { LoginView } from './features/auth/LoginView';
import { RegisterView } from './features/auth/RegisterView';
import { JobFeed } from './features/feed/JobFeed';
import { KanbanBoard } from './features/tracker/KanbanBoard';
import { JobDetailModal } from './features/detail/JobDetailModal';
import { SettingsPage } from './features/settings/SettingsPage';
import { PipelineView } from './features/pipeline/PipelineView';
import { AddJobModal } from './features/feed/AddJobModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider, useToast } from './context/ToastContext';
import { SkeletonFeed } from './components/Skeleton';
import { CommandPalette } from './components/CommandPalette';
import { SupportModal } from './components/SupportModal';

import { getStatusLabel } from './lib/jobStages';
import { Kanban, Activity } from 'lucide-react';
interface DashboardContentProps {
  settings: AppSettings;
  onSaveSettings: (settings: AppSettings) => void;
  jobs: Job[];
  totalJobs: number;
  hasMoreJobs: boolean;
  loadingMore: boolean;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onLoadMore: () => void;
  onJobUpdated: (job: Job) => void;
  onJobDeleted: (jobId: string) => void;
  onStatusChange: (jobId: string, status: JobStatus) => Promise<void>;
}

const JobDetailWrapper: React.FC<{
  jobs: Job[];
  threshold: number;
  onStatusChange: (jobId: string, status: JobStatus) => Promise<void>;
  onJobUpdated: (job: Job) => void;
  onJobDeleted: (jobId: string) => void;
}> = ({ jobs, threshold, onStatusChange, onJobUpdated, onJobDeleted }) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [singleJob, setSingleJob] = useState<Job | null>(null);
  const [loadingSingle, setLoadingSingle] = useState(false);

  const matchedJob = jobs.find((j) => j.id === id) || singleJob;

  useEffect(() => {
    if (id && !jobs.some((j) => j.id === id)) {
      setLoadingSingle(true);
      api
        .getJob(id)
        .then((j) => setSingleJob(j))
        .catch(() => setSingleJob(null))
        .finally(() => setLoadingSingle(false));
    }
  }, [id, jobs]);

  const handleClose = () => {
    navigate(-1);
  };

  if (loadingSingle) {
    return null;
  }

  return (
    <JobDetailModal
      job={matchedJob}
      threshold={threshold}
      onClose={handleClose}
      onStatusChange={onStatusChange}
      onJobUpdated={(updated) => {
        setSingleJob(updated);
        onJobUpdated(updated);
      }}
      onDeleteJob={(deletedId) => {
        onJobDeleted(deletedId);
      }}
    />
  );
};

const TrackerRoute: React.FC<{
  jobs: Job[];
  threshold: number;
  onStatusChange: (jobId: string, status: JobStatus) => Promise<void>;
  onJobUpdated: (job: Job) => void;
  onJobDeleted: (jobId: string) => void;
}> = ({ jobs, threshold, onStatusChange, onJobUpdated, onJobDeleted }) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  return (
    <>
      <KanbanBoard
        jobs={jobs}
        threshold={threshold}
        selectedJobId={id}
        onSelectJob={(job) => navigate(`/tracker/${job.id}`)}
        onStatusChange={onStatusChange}
      />
      {id && (
        <JobDetailWrapper
          jobs={jobs}
          threshold={threshold}
          onStatusChange={onStatusChange}
          onJobUpdated={onJobUpdated}
          onJobDeleted={onJobDeleted}
        />
      )}
    </>
  );
};

const TrackerLayout: React.FC<{
  currentView: 'board' | 'pipeline';
  children: React.ReactNode;
}> = ({ currentView, children }) => {
  return (
    <div className="tracker-page">
      <div className="tracker-view-header">
        <nav className="tracker-view-switcher" aria-label="Tracker views">
          <NavLink
            to="/tracker"
            end
            className={() => `tracker-view-tab ${currentView === 'board' ? 'active' : ''}`}
          >
            <Kanban size={15} />
            <span>Board</span>
          </NavLink>
          <NavLink
            to="/tracker/pipeline"
            className={() => `tracker-view-tab ${currentView === 'pipeline' ? 'active' : ''}`}
          >
            <Activity size={15} />
            <span>Pipeline & Analytics</span>
          </NavLink>
        </nav>
      </div>
      <div className="tracker-view-content">{children}</div>
    </div>
  );
};

const DashboardLayout: React.FC<DashboardContentProps> = ({
  settings,
  onSaveSettings,
  jobs,
  totalJobs,
  hasMoreJobs,
  loadingMore,
  loading,
  error,
  onRefresh,
  onLoadMore,
  onJobUpdated,
  onJobDeleted,
  onStatusChange,
}) => {
  const navigate = useNavigate();
  const location = useLocation();

  const [isAddJobOpen, setIsAddJobOpen] = useState(false);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [isSupportOpen, setIsSupportOpen] = useState(false);
  // Global shortcut for Command Palette
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const isStandalonePage =
    location.pathname.startsWith('/tracker/pipeline') ||
    location.pathname.startsWith('/pipeline') ||
    location.pathname.startsWith('/settings');

  return (
    <div className="app-container">
      {/* Navigation */}
      <DashboardHeader
        loading={loading}
        onRefresh={onRefresh}
        setIsPaletteOpen={setIsPaletteOpen}
        setIsAddJobOpen={setIsAddJobOpen}
        setIsSupportOpen={setIsSupportOpen}
      />

      {/* Main Content */}
      <main className="main-content">
        {error && (
          <div
            style={{
              padding: '1rem',
              marginBottom: '1.5rem',
              background: 'rgba(239, 68, 68, 0.15)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              borderRadius: 'var(--radius-md)',
              color: '#fca5a5',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <span>{error}</span>
            <button onClick={onRefresh} className="btn btn-secondary btn-sm">
              Retry
            </button>
          </div>
        )}

        {loading && !isStandalonePage ? (
          <SkeletonFeed count={4} />
        ) : (
          <Routes>
            <Route
              path="/feed"
              element={
                <JobFeed
                  jobs={jobs}
                  totalJobs={totalJobs}
                  hasMore={hasMoreJobs}
                  loadingMore={loadingMore}
                  onLoadMore={onLoadMore}
                  threshold={settings.threshold}
                  onSelectJob={(job) => navigate(`/jobs/${job.id}`)}
                  onJobUpdated={onJobUpdated}
                  onJobDeleted={onJobDeleted}
                  onStatusChange={onStatusChange}
                  onRefreshJobs={onRefresh}
                />
              }
            />
            <Route
              path="/tracker"
              element={
                <TrackerLayout currentView="board">
                  <TrackerRoute
                    jobs={jobs}
                    threshold={settings.threshold}
                    onStatusChange={onStatusChange}
                    onJobUpdated={onJobUpdated}
                    onJobDeleted={onJobDeleted}
                  />
                </TrackerLayout>
              }
            />
            <Route
              path="/tracker/pipeline"
              element={
                <TrackerLayout currentView="pipeline">
                  <PipelineView
                    onSelectJob={(jobId) => {
                      navigate(`/jobs/${jobId}`);
                    }}
                  />
                </TrackerLayout>
              }
            />
            <Route
              path="/tracker/:id"
              element={
                <TrackerLayout currentView="board">
                  <TrackerRoute
                    jobs={jobs}
                    threshold={settings.threshold}
                    onStatusChange={onStatusChange}
                    onJobUpdated={onJobUpdated}
                    onJobDeleted={onJobDeleted}
                  />
                </TrackerLayout>
              }
            />
            <Route path="/pipeline" element={<Navigate to="/tracker/pipeline" replace />} />
            <Route
              path="/jobs/:id"
              element={
                <>
                  <JobFeed
                    jobs={jobs}
                    totalJobs={totalJobs}
                    hasMore={hasMoreJobs}
                    loadingMore={loadingMore}
                    onLoadMore={onLoadMore}
                    threshold={settings.threshold}
                    onSelectJob={(job) => navigate(`/jobs/${job.id}`)}
                    onJobUpdated={onJobUpdated}
                    onJobDeleted={onJobDeleted}
                    onStatusChange={onStatusChange}
                    selectedJobId={location.pathname.split('/')[2]}
                    onRefreshJobs={onRefresh}
                  />
                  <JobDetailWrapper
                    jobs={jobs}
                    threshold={settings.threshold}
                    onStatusChange={onStatusChange}
                    onJobUpdated={onJobUpdated}
                    onJobDeleted={onJobDeleted}
                  />
                </>
              }
            />
            <Route
              path="/settings"
              element={<SettingsPage settings={settings} onSaveSettings={onSaveSettings} />}
            />
            <Route path="*" element={<Navigate to="/feed" replace />} />
          </Routes>
        )}

        {isAddJobOpen && (
          <AddJobModal
            onClose={() => setIsAddJobOpen(false)}
            onJobAdded={(newJob) => {
              onJobUpdated(newJob);
              onRefresh();
            }}
          />
        )}

        <CommandPalette
          isOpen={isPaletteOpen}
          onClose={() => setIsPaletteOpen(false)}
          jobs={jobs}
          onOpenAddJob={() => setIsAddJobOpen(true)}
          onRefreshJobs={onRefresh}
        />

        <SupportModal isOpen={isSupportOpen} onClose={() => setIsSupportOpen(false)} />
      </main>
    </div>
  );
};

const DashboardRoot: React.FC = () => {
  const { user, token, loading: authLoading, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [totalJobs, setTotalJobs] = useState<number>(0);
  const [nextOffset, setNextOffset] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [userCount, setUserCount] = useState<number | null>(null);
  const fetchSeqRef = useRef(0);

  useEffect(() => {
    if (!user) {
      api
        .getRegistrationStatus()
        .then((status) => {
          if (typeof status.userCount === 'number') {
            setUserCount(status.userCount);
          }
        })
        .catch(() => {});
    }
  }, [user]);

  // Sync API client with current settings & token
  useEffect(() => {
    api.setBaseUrl(settings.apiUrl);
    api.setApiKey(token || settings.apiKey || null);
  }, [settings, token]);

  const PAGE_SIZE = 200;

  const fetchJobs = useCallback(async () => {
    if (!token && !settings.apiKey) {
      setLoading(false);
      return;
    }
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    try {
      const page = await api.getJobsPage({
        limit: PAGE_SIZE,
        offset: 0,
        sort_by: 'fit_score',
        order: 'desc',
      });
      if (seq !== fetchSeqRef.current) return;
      setJobs(page.jobs);
      setTotalJobs(page.total);
      setNextOffset(page.jobs.length);
    } catch (err: any) {
      if (seq !== fetchSeqRef.current) return;
      if (err.status === 401) {
        logout();
        return;
      }
      setError(err.message || 'Failed to load jobs from server');
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [token, settings.apiKey, logout]);

  const loadMoreJobs = useCallback(async () => {
    if ((!token && !settings.apiKey) || loadingMore || nextOffset >= totalJobs) {
      return;
    }
    const seq = fetchSeqRef.current;
    setLoadingMore(true);
    try {
      const page = await api.getJobsPage({
        limit: PAGE_SIZE,
        offset: nextOffset,
        sort_by: 'fit_score',
        order: 'desc',
      });
      if (seq !== fetchSeqRef.current) return;
      setJobs((prev) => {
        const seen = new Set(prev.map((j) => j.id));
        const next = page.jobs.filter((j) => !seen.has(j.id));
        return [...prev, ...next];
      });
      setTotalJobs(page.total);
      setNextOffset((prev) => prev + page.jobs.length);
    } catch (err: any) {
      if (seq !== fetchSeqRef.current) return;
      if (err.status === 401) {
        logout();
        return;
      }
      toast.error(`Failed to load more jobs: ${err.message || 'Unknown error'}`);
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoadingMore(false);
      }
    }
  }, [token, settings.apiKey, loadingMore, nextOffset, totalJobs, logout, toast]);

  useEffect(() => {
    if (user) {
      fetchJobs();
    }
  }, [user, fetchJobs]);

  const handleStatusChange = async (jobId: string, newStatus: JobStatus) => {
    const previousStatus = jobs.find((j) => j.id === jobId)?.status;
    try {
      const updated = await api.updateStatus(jobId, newStatus);
      setJobs((prev) => prev.map((j) => (j.id === jobId ? updated : j)));

      const label = getStatusLabel(newStatus);
      if (previousStatus && previousStatus !== newStatus) {
        toast.undoable(`Marked ${label}`, 'Undo', async () => {
          try {
            const current = jobs.find((j) => j.id === jobId)?.status;
            if (current && current !== newStatus) {
              return;
            }
            const reverted = await api.updateStatus(jobId, previousStatus);
            setJobs((prev) => prev.map((j) => (j.id === jobId ? reverted : j)));
            toast.success(`Moved back to ${getStatusLabel(previousStatus)}`);
          } catch (err: any) {
            toast.error(`Could not undo: ${err.message || 'Unknown error'}`);
          }
        });
      } else {
        toast.success(`Stage set to ${label}`);
      }
    } catch (err: any) {
      toast.error(`Failed to update status: ${err.message || 'Unknown error'}`);
    }
  };

  const handleJobUpdated = (updatedJob: Job) => {
    setJobs((prev) => prev.map((j) => (j.id === updatedJob.id ? updatedJob : j)));
  };

  const handleJobDeleted = (deletedId: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== deletedId));
    setTotalJobs((prev) => Math.max(0, prev - 1));
    setNextOffset((prev) => Math.max(0, prev - 1));
  };

  const handleSaveSettings = (newSettings: AppSettings) => {
    setSettings(newSettings);
    saveSettings(newSettings);
    fetchJobs();
  };

  if (authLoading) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-muted)',
        }}
      >
        Authenticating...
      </div>
    );
  }

  if (!user) {
    return (
      <Routes>
        <Route
          path="/login"
          element={<LoginView onSwitchToRegister={() => navigate('/register')} />}
        />
        <Route
          path="/register"
          element={<RegisterView onSwitchToLogin={() => navigate('/login')} />}
        />
        <Route
          path="*"
          element={
            userCount === 0 ? (
              <RegisterView onSwitchToLogin={() => navigate('/login')} />
            ) : (
              <LoginView onSwitchToRegister={() => navigate('/register')} />
            )
          }
        />
      </Routes>
    );
  }

  return (
    <ErrorBoundary fallbackTitle="Dashboard Error">
      <DashboardLayout
        settings={settings}
        onSaveSettings={handleSaveSettings}
        jobs={jobs}
        totalJobs={totalJobs}
        hasMoreJobs={nextOffset < totalJobs}
        loadingMore={loadingMore}
        loading={loading}
        error={error}
        onRefresh={fetchJobs}
        onLoadMore={loadMoreJobs}
        onJobUpdated={handleJobUpdated}
        onJobDeleted={handleJobDeleted}
        onStatusChange={handleStatusChange}
      />
    </ErrorBoundary>
  );
};

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <DashboardRoot />
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
};
