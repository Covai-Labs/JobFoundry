export interface FitNotes {
  reasoning?: string;
  error?: string;
  matching_skills?: string[];
  missing_skills?: string[];
}

export type JobStatus =
  | 'new'
  | 'rejected_by_score'
  | 'saved'
  | 'tailored'
  | 'applied'
  | 'interview'
  | 'offer'
  | 'rejected'
  | 'archived'
  | 'invalid_job'
  | 'score_failed'
  | 'tailor_failed';

export interface ApplicationAnswerSnapshot {
  question: string;
  answer: string;
  status: 'submitted' | 'draft';
  source?: 'draft' | 'saved' | 'manual' | 'autofill';
}

export interface ApplicationSubmission {
  id: string;
  job_id: string;
  confirmed_at: number;
  cv_version?: string | null;
  cv_label?: string | null;
  answers: ApplicationAnswerSnapshot[];
  source: 'extension' | 'manual';
  follow_up_at?: number | null;
  follow_up_note?: string | null;
  created_at: number;
  updated_at: number;
}

export interface Job {
  id: string;
  title: string;
  company: string;
  location?: string | null;
  url: string;
  source: string;
  posted_at?: number | null;
  description?: string | null;
  fingerprint?: string | null;
  liveness: 'active' | 'expired' | 'unknown';
  fit_score?: number | null;
  fit_notes?: string | null;
  status: JobStatus;
  tailored_resume_id?: string | null;
  repost_status?: string | null;
  repost_confidence?: 'high' | 'medium' | 'none' | null;
  application?: ApplicationSubmission | null;
  created_at: number;
  updated_at: number;
}

export interface JobFilters {
  status?: string;
  source?: string;
  min_score?: number;
  ingested_within_days?: number;
  search?: string;
  sort_by?: 'fit_score' | 'created_at' | 'updated_at' | 'title' | 'company' | 'status';
  order?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface JobsPage {
  jobs: Job[];
  total: number;
  limit: number;
  offset: number;
}

export interface TailorResponse {
  job: Job;
  tailored_resume_id: string;
}
