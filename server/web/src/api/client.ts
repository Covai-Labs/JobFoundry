import { ApplicationSubmission, Job, JobFilters, TailorResponse } from '../types/job';

export interface User {
  id: string;
  email: string;
  name: string;
  apiKey: string;
  isAdmin?: boolean;
}

export interface AuthResponse {
  user: User;
  token: string;
}

export interface RegistrationStatus {
  open: boolean;
  environmentLocked: boolean;
  userCount?: number;
}

export type FactCategory = 'preference' | 'constraint' | 'context' | 'style' | 'compensation';

export interface UserResume {
  id: string;
  userId: string;
  title: string;
  resume: Record<string, any>;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface UserFact {
  id: string;
  userId: string;
  category: FactCategory;
  factText: string;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export type ExportFormat = 'json-resume' | 'csv' | 'archive';

export interface TailoredJob {
  id: string;
  title: string;
  company: string;
  tailored_resume_id: string;
  updated_at?: number | null;
}

export interface FunnelStageData {
  id: 'captured' | 'tailored' | 'applied' | 'interview' | 'offer';
  label: string;
  count: number;
  conversionRate: number;
  /** Per-stage breakdown of applications that stopped here, keyed by outcome label. */
  stopped?: Record<string, number>;
}

export interface FunnelData {
  total: number;
  stages: FunnelStageData[];
  by_status: Record<string, number>;
}

export interface ExportDownload {
  blob: Blob;
  filename: string;
}

export interface DiagnosticsInfo {
  status: string;
  uptime: number;
  timestamp: number;
  version: string;
  database: {
    totalJobs: number;
    unscoredJobs: number;
    newJobs: number;
    appliedJobs: number;
    rejectedJobs: number;
    totalUsers: number;
    totalResumes: number;
  };
  environment: {
    nodeVersion: string;
    platform: string;
  };
}

export interface ApiClientConfig {
  baseUrl?: string;
  apiKey?: string | null;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class ApiClient {
  private baseUrl: string;
  private apiKey: string | null;

  constructor(config?: ApiClientConfig) {
    const defaultUrl =
      import.meta.env.VITE_API_URL !== undefined
        ? import.meta.env.VITE_API_URL
        : typeof window !== 'undefined'
          ? window.location.origin
          : 'http://localhost:8080';
    this.baseUrl = (config?.baseUrl ?? defaultUrl).replace(/\/$/, '');
    this.apiKey = config?.apiKey || null;
  }

  setApiKey(key: string | null) {
    this.apiKey = key;
  }

  setBaseUrl(url: string) {
    this.baseUrl = url.replace(/\/$/, '');
  }

  /**
   * Send an authenticated API request and return the raw Response.
   *
   * @throws {ApiError} When the server returns a non-success status.
   */
  private async requestRaw(path: string, options: RequestInit = {}): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      ...(options.headers as Record<string, string>),
    };

    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const response = await fetch(url, {
      ...options,
      headers,
    });

    if (!response.ok) {
      let errorMessage = response.statusText;
      let details;
      try {
        const errorJson = await response.json();
        errorMessage = errorJson.error || errorJson.message || errorMessage;
        details = errorJson;
      } catch {
        // Response wasn't JSON
      }
      console.error(
        '[API Error] %s %s (%s):',
        options.method || 'GET',
        url,
        response.status,
        errorMessage,
        details
      );
      throw new ApiError(response.status, errorMessage, details);
    }

    return response;
  }

  /**
   * Send an authenticated API request and decode its JSON response.
   *
   * @throws {ApiError} When the server returns a non-success status.
   */
  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await this.requestRaw(path, options);
    return response.json();
  }

  /**
   * Send an authenticated API request and return its binary blob response.
   *
   * @throws {ApiError} When the server returns a non-success status.
   */
  private async requestBlob(path: string, options: RequestInit = {}): Promise<Blob> {
    const response = await this.requestRaw(path, options);
    return response.blob();
  }

  // --- Auth Endpoints ---
  async login(payload: { email: string; password: string }): Promise<AuthResponse> {
    return this.request<AuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async register(payload: {
    email: string;
    password: string;
    name?: string;
  }): Promise<AuthResponse> {
    return this.request<AuthResponse>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getRegistrationStatus(): Promise<RegistrationStatus> {
    return this.request<RegistrationStatus>('/api/v1/auth/registration');
  }

  async updateRegistrationStatus(open: boolean): Promise<RegistrationStatus> {
    return this.request<RegistrationStatus>('/api/v1/admin/registration', {
      method: 'PUT',
      body: JSON.stringify({ open }),
    });
  }

  async getMe(): Promise<User> {
    const res = await this.request<{ user: User }>('/api/v1/auth/me');
    return res.user;
  }

  async rotateApiKey(): Promise<string> {
    const res = await this.request<{ apiKey: string }>('/api/v1/auth/api-key/rotate', {
      method: 'POST',
    });
    return res.apiKey;
  }

  // --- Resume Endpoints ---
  async getResumes(): Promise<UserResume[]> {
    const res = await this.request<{ resumes: UserResume[] }>('/api/v1/resumes');
    return res.resumes;
  }

  async getActiveResume(): Promise<UserResume | null> {
    const res = await this.request<{ resume: UserResume | null }>('/api/v1/resumes/active');
    return res.resume;
  }

  async uploadResume(payload: {
    title?: string;
    resumeJson: Record<string, any> | string;
    setActive?: boolean;
  }): Promise<UserResume> {
    const res = await this.request<{ resume: UserResume }>('/api/v1/resumes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.resume;
  }

  async setActiveResume(id: string): Promise<boolean> {
    const res = await this.request<{ ok: boolean }>(`/api/v1/resumes/${id}/active`, {
      method: 'PUT',
    });
    return res.ok;
  }

  async deleteResume(id: string): Promise<boolean> {
    const res = await this.request<{ ok: boolean }>(`/api/v1/resumes/${id}`, {
      method: 'DELETE',
    });
    return res.ok;
  }

  async patchResume(
    id: string,
    payload: { title?: string; resumeJson?: Record<string, unknown> }
  ): Promise<UserResume> {
    const res = await this.request<{ resume: UserResume }>(`/api/v1/resumes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return res.resume;
  }

  async suggestRoles(payload?: { resume?: Record<string, unknown>; resumeId?: string }): Promise<{
    ok: boolean;
    roles: string[];
    source?: 'llm' | 'heuristic';
    notice?: string;
  }> {
    return this.request<{
      ok: boolean;
      roles: string[];
      source?: 'llm' | 'heuristic';
      notice?: string;
    }>('/api/v1/resumes/suggest-roles', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  }

  // --- Candidate Facts Endpoints ---
  async getFacts(options?: { activeOnly?: boolean }): Promise<UserFact[]> {
    const query = options?.activeOnly ? '?active=true' : '';
    const res = await this.request<{ facts: UserFact[] }>(`/api/v1/facts${query}`);
    return res.facts;
  }

  async createFact(payload: {
    category?: FactCategory;
    factText: string;
    isActive?: boolean;
  }): Promise<UserFact> {
    const res = await this.request<{ fact: UserFact }>('/api/v1/facts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.fact;
  }

  async patchFact(
    id: string,
    payload: { category?: FactCategory; factText?: string; isActive?: boolean }
  ): Promise<UserFact> {
    const res = await this.request<{ fact: UserFact }>(`/api/v1/facts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return res.fact;
  }

  async deleteFact(id: string): Promise<boolean> {
    const res = await this.request<{ ok: boolean }>(`/api/v1/facts/${id}`, {
      method: 'DELETE',
    });
    return res.ok;
  }

  async parseResumeRaw(payload: { text: string }): Promise<{
    ok: boolean;
    resumeJson: Record<string, unknown>;
  }> {
    return this.request<{ ok: boolean; resumeJson: Record<string, unknown> }>(
      '/api/v1/resumes/parse-raw',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }

  // --- Job Endpoints ---
  async parseJd(payload: { text?: string; markdown?: string; url?: string }): Promise<{
    ok: boolean;
    job: {
      title: string;
      company: string;
      location: string | null;
      salary: string | null;
      employmentType: string | null;
      description: string;
      requirements: string[];
      url?: string;
    };
  }> {
    return this.request('/api/v1/jobs/parse-jd', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async ingestJobs(jobs: Partial<Job>[] | Partial<Job>): Promise<{
    ingested: number;
    deduped: number;
    ids: string[];
  }> {
    const payload = Array.isArray(jobs) ? jobs : [jobs];
    return this.request('/api/v1/jobs/ingest', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getJobsPage(filters: JobFilters = {}): Promise<{
    jobs: Job[];
    total: number;
    limit: number;
    offset: number;
  }> {
    const params = new URLSearchParams();
    if (filters.status) params.set('status', filters.status);
    if (filters.source) params.set('source', filters.source);
    if (filters.min_score !== undefined) params.set('min_score', String(filters.min_score));
    if (filters.ingested_within_days !== undefined)
      params.set('ingested_within_days', String(filters.ingested_within_days));
    if (filters.search) params.set('search', filters.search);
    if (filters.sort_by) params.set('sort_by', filters.sort_by);
    if (filters.order) params.set('order', filters.order);
    if (filters.limit !== undefined) params.set('limit', String(filters.limit));
    if (filters.offset !== undefined) params.set('offset', String(filters.offset));

    const queryString = params.toString();
    const path = `/api/v1/jobs${queryString ? `?${queryString}` : ''}`;
    const res = await this.request<{
      jobs: Job[];
      total?: number;
      limit?: number;
      offset?: number;
    }>(path);
    return {
      jobs: res.jobs,
      total: res.total ?? res.jobs.length,
      limit: res.limit ?? filters.limit ?? res.jobs.length,
      offset: res.offset ?? filters.offset ?? 0,
    };
  }

  async getJobs(filters: JobFilters = {}): Promise<Job[]> {
    const page = await this.getJobsPage(filters);
    return page.jobs;
  }

  async getTailoredJobs(): Promise<TailoredJob[]> {
    const res = await this.request<{ jobs: TailoredJob[] }>('/api/v1/export/tailored-jobs', {
      signal: AbortSignal.timeout(15000),
    });
    return res.jobs;
  }

  async getJob(id: string): Promise<Job> {
    const res = await this.request<{ job: Job }>(`/api/v1/jobs/${id}`);
    return res.job;
  }

  async getApplication(id: string): Promise<ApplicationSubmission | null> {
    const res = await this.request<{ ok: boolean; application: ApplicationSubmission | null }>(
      `/api/v1/jobs/${id}/application`
    );
    return res.application ?? null;
  }

  async updateStatus(id: string, status: string): Promise<Job> {
    const res = await this.request<{ job: Job }>(`/api/v1/jobs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    return res.job;
  }

  async updateJobDescription(id: string, description: string): Promise<Job> {
    const res = await this.request<{ job: Job }>(`/api/v1/jobs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ description }),
    });
    return res.job;
  }

  async decantJob(id: string): Promise<{ ok: boolean; job: Job; description: string }> {
    return this.request<{ ok: boolean; job: Job; description: string }>(
      `/api/v1/jobs/${id}/decant`,
      {
        method: 'POST',
      }
    );
  }

  async sanitizeJob(
    id: string,
    opts: { refetch?: boolean } = {}
  ): Promise<{ ok: boolean; job: Job; parsed?: any }> {
    return this.request<{ ok: boolean; job: Job; parsed?: any }>(`/api/v1/jobs/${id}/sanitize`, {
      method: 'POST',
      body: JSON.stringify(opts),
    });
  }

  async deleteJob(id: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/api/v1/jobs/${id}`, {
      method: 'DELETE',
    });
  }

  async tailor(id: string): Promise<TailorResponse> {
    return this.request<TailorResponse>(`/api/v1/jobs/${id}/tailor`, {
      method: 'POST',
    });
  }

  async rescoreJob(id: string): Promise<{ ok: boolean; job: Job }> {
    return this.request<{ ok: boolean; job: Job }>(`/api/v1/jobs/${id}/score`, {
      method: 'POST',
    });
  }

  async getCopilotData(id: string): Promise<{ ok: boolean; data: CopilotArtifacts }> {
    return this.request<{ ok: boolean; data: CopilotArtifacts }>(`/api/v1/jobs/${id}/copilot`);
  }

  async generateCopilotOutreach(
    id: string,
    persona: 'recruiter' | 'hiring_manager' = 'recruiter'
  ): Promise<{ ok: boolean; outreach: CopilotOutreachData }> {
    return this.request<{ ok: boolean; outreach: CopilotOutreachData }>(
      `/api/v1/jobs/${id}/copilot/outreach`,
      {
        method: 'POST',
        body: JSON.stringify({ persona }),
      }
    );
  }

  async generateCopilotQA(
    id: string,
    question: string
  ): Promise<{ ok: boolean; qa: CopilotQAItem; qa_history: CopilotQAItem[] }> {
    return this.request<{ ok: boolean; qa: CopilotQAItem; qa_history: CopilotQAItem[] }>(
      `/api/v1/jobs/${id}/copilot/qa`,
      {
        method: 'POST',
        body: JSON.stringify({ question }),
      }
    );
  }

  async updateCopilotQA(
    id: string,
    qaId: string,
    answer: string
  ): Promise<{ ok: boolean; qa: CopilotQAItem; qa_history: CopilotQAItem[] }> {
    return this.request<{ ok: boolean; qa: CopilotQAItem; qa_history: CopilotQAItem[] }>(
      `/api/v1/jobs/${id}/copilot/qa/${qaId}`,
      {
        method: 'PUT',
        body: JSON.stringify({ answer }),
      }
    );
  }

  async deleteCopilotQA(
    id: string,
    qaId: string
  ): Promise<{ ok: boolean; qa_history: CopilotQAItem[] }> {
    return this.request<{ ok: boolean; qa_history: CopilotQAItem[] }>(
      `/api/v1/jobs/${id}/copilot/qa/${qaId}`,
      {
        method: 'DELETE',
      }
    );
  }

  async generateCopilotCoverLetter(
    id: string
  ): Promise<{ ok: boolean; cover_letter: CopilotCoverLetterData }> {
    return this.request<{ ok: boolean; cover_letter: CopilotCoverLetterData }>(
      `/api/v1/jobs/${id}/copilot/cover-letter`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
  }

  async getPromptTemplateDefaults(): Promise<{ ok: boolean; defaults: PromptTemplateDefaults }> {
    return this.request<{ ok: boolean; defaults: PromptTemplateDefaults }>(
      '/api/v1/settings/prompt-templates/defaults'
    );
  }

  getArtifactUrl(id: string, filename: string): string {
    return `${this.baseUrl}/api/v1/jobs/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(filename)}`;
  }

  async downloadPdf(id: string): Promise<Blob> {
    const filename = 'resume.pdf';
    const url = this.getArtifactUrl(id, filename);
    const headers: Record<string, string> = {};
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const response = await fetch(url, { headers });
    if (!response.ok) {
      throw new ApiError(response.status, `Failed to download ${filename}`);
    }
    return response.blob();
  }

  async downloadAts(id: string): Promise<string> {
    const url = this.getArtifactUrl(id, 'resume.txt');
    const headers: Record<string, string> = {};
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const response = await fetch(url, { headers });
    if (!response.ok) {
      throw new ApiError(response.status, 'Failed to download ATS text');
    }
    return response.text();
  }

  /**
   * Render a master-resume preview PDF for one theme.
   *
   * The resume JSON is POSTed so the editor can preview an unsaved draft, and
   * the request is authenticated with the `Authorization` header: an iframe
   * `src` cannot carry credentials, and keys must never travel in a URL.
   */
  async getMasterResumePreviewPdf(
    theme: string,
    resume?: Record<string, unknown>,
    pageMode?: 'single' | 'multi'
  ): Promise<Blob> {
    return this.requestBlob('/api/v1/master-resume/preview-pdf', {
      method: 'POST',
      body: JSON.stringify({ theme, resume, ...(pageMode ? { page_mode: pageMode } : {}) }),
    });
  }

  async downloadExport(
    format: ExportFormat,
    options?: { jobId?: string }
  ): Promise<ExportDownload> {
    const params = new URLSearchParams({ format });
    if (options?.jobId) {
      params.set('job_id', options.jobId);
    }
    const url = `${this.baseUrl}/api/v1/export?${params.toString()}`;
    const headers: Record<string, string> = {};
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const response = await fetch(url, { headers });
    if (!response.ok) {
      let errorMessage = response.statusText;
      try {
        const errorJson = await response.json();
        errorMessage = errorJson.error || errorJson.message || errorMessage;
      } catch {
        // Response wasn't JSON
      }
      throw new ApiError(response.status, errorMessage || 'Failed to export data');
    }

    const disposition = response.headers.get('content-disposition') || '';
    const match = /filename="?([^";]+)"?/i.exec(disposition);
    const fallback =
      format === 'json-resume'
        ? options?.jobId
          ? `json-resume-${options.jobId}.json`
          : 'json-resume.json'
        : `jobfoundry-${format === 'csv' ? 'jobs' : 'export'}-${new Date()
            .toISOString()
            .slice(0, 10)}.${format === 'csv' ? 'csv' : 'zip'}`;

    return {
      blob: await response.blob(),
      filename: match?.[1] || fallback,
    };
  }

  async getPipelineStats(): Promise<{
    total: number;
    unscored: number;
    scored: number;
    tailored: number;
    failed: number;
  }> {
    const res = await this.request<{
      ok: boolean;
      stats: { total: number; unscored: number; scored: number; tailored: number; failed: number };
    }>('/api/v1/pipeline/stats');
    return res.stats;
  }

  async getFunnelStats(): Promise<FunnelData> {
    const res = await this.request<{
      ok: boolean;
      funnel: FunnelData;
    }>('/api/v1/analytics/funnel');
    return res.funnel;
  }

  async getExtensionSearchRuns(): Promise<
    Array<{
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
    }>
  > {
    const res = await this.request<{
      runs: Array<{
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
      }>;
    }>('/api/v1/extension/search-runs');
    return Array.isArray(res.runs) ? res.runs : [];
  }

  async getPipelineJobs(paramsObj: { sort_by?: string; order?: string } = {}): Promise<any[]> {
    const params = new URLSearchParams();
    if (paramsObj.sort_by) params.set('sort_by', paramsObj.sort_by);
    if (paramsObj.order) params.set('order', paramsObj.order);
    const qs = params.toString();
    const res = await this.request<{ ok: boolean; jobs: any[] }>(
      `/api/v1/pipeline/jobs${qs ? `?${qs}` : ''}`
    );
    return res.jobs;
  }

  async getTailoredResume(id: string): Promise<Record<string, any> | null> {
    const url = this.getArtifactUrl(id, 'resume.json');
    const headers: Record<string, string> = {};
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }
    try {
      const response = await fetch(url, { headers });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  }

  async getDiagnostics(): Promise<DiagnosticsInfo> {
    return this.request<DiagnosticsInfo>('/api/v1/diagnostics');
  }

  async getSettings(): Promise<SystemSettingsResponse> {
    return this.request<SystemSettingsResponse>('/api/v1/settings');
  }

  async getConnections(): Promise<LLMConnection[]> {
    const res = await this.request<{ ok: boolean; connections: LLMConnection[] }>(
      '/api/v1/settings/connections'
    );
    return res.connections;
  }

  async createConnection(payload: {
    name: string;
    apiType: string;
    baseUrl: string;
    apiKey?: string;
  }): Promise<LLMConnection> {
    const res = await this.request<{ ok: boolean; connection: LLMConnection }>(
      '/api/v1/settings/connections',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return res.connection;
  }

  async updateConnection(
    id: string,
    payload: {
      name?: string;
      apiType?: string;
      baseUrl?: string;
      apiKey?: string;
    }
  ): Promise<LLMConnection> {
    const res = await this.request<{ ok: boolean; connection: LLMConnection }>(
      `/api/v1/settings/connections/${id}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
    return res.connection;
  }

  async deleteConnection(id: string): Promise<boolean> {
    const res = await this.request<{ ok: boolean; deleted: boolean }>(
      `/api/v1/settings/connections/${id}`,
      {
        method: 'DELETE',
      }
    );
    return res.ok;
  }

  async testConnection(
    id: string,
    payload?: { apiKey?: string; model?: string }
  ): Promise<TestConnectionResponse> {
    return this.request<TestConnectionResponse>(`/api/v1/settings/connections/${id}/test`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  }

  async updateSettings(
    payload: Partial<SystemSettings>
  ): Promise<{ ok: boolean } & SystemSettingsResponse> {
    return this.request<{ ok: boolean } & SystemSettingsResponse>('/api/v1/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async testLlmConnection(payload: {
    model?: string;
    apiKey?: string;
    apiBase?: string;
    provider?: string;
    connectionId?: string;
    feature?: 'gateway' | 'scorer' | 'tailor' | 'copilot';
  }): Promise<TestLlmResponse> {
    return this.request<TestLlmResponse>('/api/v1/settings/test-llm', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async fetchModels(payload: {
    model?: string;
    apiKey?: string;
    apiBase?: string;
    provider?: string;
    connectionId?: string;
    feature?: 'gateway' | 'scorer' | 'tailor' | 'copilot';
  }): Promise<FetchModelsResponse> {
    return this.request<FetchModelsResponse>('/api/v1/settings/fetch-models', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getExtensionConfig(): Promise<ExtensionConfig> {
    return this.request<ExtensionConfig>('/api/v1/extension/config');
  }

  async searchEmployers(q: string, ats = '', limit = 20): Promise<EmployerSearchResponse> {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (ats.trim()) params.set('ats', ats.trim());
    params.set('limit', String(limit));
    return this.request<EmployerSearchResponse>(`/api/v1/employers/search?${params.toString()}`);
  }

  async updateExtensionConfig(
    patch: Partial<ExtensionConfig>
  ): Promise<{ ok: boolean; config: ExtensionConfig }> {
    return this.request<{ ok: boolean; config: ExtensionConfig }>('/api/v1/extension/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }
}

export interface TitleFilterConfig {
  positive: string[];
  negative: string[];
}

export interface LocationFilterConfig {
  allow: string[];
  block: string[];
}

export interface TrackedCompany {
  id: string;
  name: string;
  careers_url: string;
  enabled: boolean;
}

export interface EmployerBoard {
  name: string;
  ats: string;
  region: string | null;
  board: string;
  careers_url: string;
}

export interface EmployerSearchResponse {
  total: number;
  totalRegistry: number;
  results: EmployerBoard[];
}

export interface ExtensionConfig {
  serverUrl?: string | null;
  apiKey?: string | null;
  userEmail?: string | null;
  fitThreshold?: number;
  scanIntervalHours: number;
  passiveMode: boolean;
  activeMode: boolean;
  activeModeDelayMs?: number;
  maxPostingAgeDays: number;
  titleFilter: TitleFilterConfig;
  locationFilter: LocationFilterConfig;
  portals: Record<string, boolean | any>;
  trackedCompanies: TrackedCompany[];
  searchBoards?: Record<string, boolean>;
  searchMaxResultsPerTerm?: number;
  adzunaAppId?: string | null;
  adzunaAppKey?: string | null;
  adzunaCountry?: string | null;
  updatedAt?: number | null;
}

export interface SettingMeta {
  source: 'user' | 'system' | 'env' | 'default';
  hasCustomKey: boolean;
  updatedAt: number | null;
  type: 'string' | 'number' | 'boolean';
  secret: boolean;
}

export interface LLMConnection {
  id: string;
  name: string;
  apiType: string;
  baseUrl: string;
  apiKey: string;
  isConfigured: boolean;
  isBuiltIn: boolean;
  inUseBy: string[];
  createdAt: number;
  updatedAt: number;
}

export interface TestConnectionResponse {
  ok: boolean;
  success?: boolean;
  connectionId?: string;
  endpoint: string;
  latencyMs?: number;
  message?: string;
  error?: string;
}

export interface SystemSettings {
  default_llm_model?: string;
  default_llm_provider?: string;
  default_llm_api_key?: string;
  default_llm_api_base?: string;
  gateway_connection_id?: string;
  scorer_connection_id?: string;
  tailor_connection_id?: string;
  copilot_connection_id?: string;
  scorer_inherit_default?: boolean;
  scorer_inherit_model?: boolean;
  tailor_inherit_default?: boolean;
  tailor_inherit_model?: boolean;
  copilot_inherit_default?: boolean;
  scorer_model: string;
  scorer_provider: string;
  scorer_api_key: string;
  scorer_api_base: string;
  scorer_threshold: number;
  worker_enabled: boolean;
  worker_poll_interval_seconds: number;
  tailor_model: string;
  tailor_provider?: string;
  tailor_api_key: string;
  tailor_api_base: string;
  tailor_theme: string;
  tailor_page_mode?: 'single' | 'multi';
  tailor_style?: string;
  tailor_pipeline_mode?: string;
  tailor_instructions?: string;
  tailor_enable_final_check?: boolean;
  tailor_final_check_model?: string;
  tailor_prompt_strategy_and_basics?: string;
  tailor_prompt_work?: string;
  tailor_prompt_projects?: string;
  tailor_prompt_qualifications?: string;
  tailor_prompt_monolithic?: string;
  tailor_prompt_final_check?: string;
  tailor_timeout_seconds: number;
  copilot_inherit_model?: boolean;
  copilot_model?: string;
  copilot_provider?: string;
  copilot_api_key?: string;
  copilot_api_base?: string;
  copilot_stop_slop_enabled?: boolean;
  copilot_constraints?: string;
  copilot_system_prompt_template?: string;
  copilot_outreach_prompt_template?: string;
  copilot_qa_prompt_template?: string;
  copilot_cover_letter_prompt_template?: string;
  observability_provider?: string;
  opik_enabled: boolean;
  opik_project_name: string;
  opik_api_key: string;
  opik_workspace: string;
  opik_url_override: string;
  langfuse_enabled?: boolean;
  langfuse_public_key?: string;
  langfuse_secret_key?: string;
  langfuse_host?: string;
  langsmith_enabled?: boolean;
  langsmith_api_key?: string;
  langsmith_project?: string;
  langsmith_endpoint?: string;
  theme_color_mode: string;
  theme_accent: string;
  [key: string]: any;
}

export interface CopilotOutreachData {
  connection_note: string;
  connection_note_char_count: number;
  connection_note_tier_fits: {
    free_200: boolean;
    premium_300: boolean;
  };
  inmail_subject: string;
  inmail_body: string;
  persona_used: string;
  matched_projects: string[];
  validation_warning?: string | null;
}

export interface CopilotQAItem {
  id?: string;
  question: string;
  answer: string;
  situation?: string;
  task?: string;
  action?: string;
  result?: string;
  knockout_warning?: string | null;
  validation_warning?: string | null;
  user_edited?: boolean;
  star_structure?: {
    situation: string;
    task: string;
    action: string;
    result: string;
  };
  matched_evidence?: string[];
  created_at?: number;
  updated_at?: number;
}

export interface CopilotCoverLetterData {
  cover_letter: string;
  word_count: number;
  paragraph_breakdown: {
    hook: string;
    evidence: string;
    alignment: string;
  };
  highlighted_skills: string[];
  validation_warning?: string | null;
}

export interface CopilotArtifacts {
  outreach: CopilotOutreachData | null;
  qa_history: CopilotQAItem[];
  cover_letter: CopilotCoverLetterData | null;
  updated_at?: number;
}

export interface PromptTemplateDefaults {
  copilot_system_prompt_template: string;
  copilot_outreach_prompt_template: string;
  copilot_qa_prompt_template: string;
  copilot_cover_letter_prompt_template: string;
  tailor_prompt_strategy_and_basics?: string;
  tailor_prompt_work?: string;
  tailor_prompt_projects?: string;
  tailor_prompt_qualifications?: string;
  tailor_prompt_monolithic?: string;
  tailor_prompt_final_check?: string;
}

export interface SystemSettingsResponse {
  settings: SystemSettings;
  meta: Record<string, SettingMeta>;
}

export interface TestLlmResponse {
  success: boolean;
  latencyMs?: number;
  model?: string;
  provider?: string;
  apiBase?: string;
  message?: string;
  error?: string;
}

export interface FetchModelsResponse {
  success: boolean;
  models: { id: string; name: string }[];
  cached?: boolean;
  error?: string;
}

export const api = new ApiClient();
