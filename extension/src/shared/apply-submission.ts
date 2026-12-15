export type SubmissionPortal = 'greenhouse' | 'lever' | 'ashby' | 'other';

export type SubmissionDetectionState = 'confirmed' | 'validation_error' | 'form_open' | 'ambiguous';

export interface SubmissionSignals {
  url: string;
  title?: string;
  text?: string;
  hasApplicationForm: boolean;
  hasSubmitControl: boolean;
  validationErrors: string[];
  confirmationSelectorsMatched?: boolean;
}

export interface SubmissionDetectionResult {
  state: SubmissionDetectionState;
  portal: SubmissionPortal;
  reason: string;
}

export type AnswerSnapshotStatus = 'submitted' | 'draft';
export type AnswerSnapshotSource = 'draft' | 'saved' | 'manual' | 'autofill';

export interface AnswerSnapshotEntry {
  question: string;
  answer: string;
  status: AnswerSnapshotStatus;
  source: AnswerSnapshotSource;
}

export interface ApplicationSubmissionPayload {
  confirmedAt: number;
  cvVersion: string | null;
  cvLabel: string | null;
  answers: AnswerSnapshotEntry[];
  source: 'extension' | 'manual';
  followUpAt: number | null;
  followUpNote: string | null;
}

const CONFIRMATION_PHRASES = [
  'thank you for applying',
  'thanks for applying',
  'your application has been submitted',
  'application has been submitted',
  'application submitted',
  'we have received your application',
  "we've received your application",
  'application received',
  'thank you for your application',
];

const ERROR_PHRASES = [
  'is required',
  'required field',
  'please fill',
  'please complete',
  'please fix',
  'cannot be blank',
  'must be valid',
  'invalid email',
  'invalid phone',
  'there was a problem',
  'errors below',
];

export function detectPortal(rawUrl: string): SubmissionPortal {
  try {
    const { protocol, hostname } = new URL(rawUrl);
    if (protocol !== 'https:') return 'other';
    if (/^(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io$/.test(hostname)) return 'greenhouse';
    if (/^jobs(?:\.eu)?\.lever\.co$/.test(hostname)) return 'lever';
    if (hostname === 'jobs.ashbyhq.com') return 'ashby';
  } catch {
    // Ignore malformed URLs
  }
  return 'other';
}

function hasConfirmationText(text: string): boolean {
  const lower = text.toLowerCase();
  return CONFIRMATION_PHRASES.some((phrase) => lower.includes(phrase));
}

function hasPortalConfirmationUrl(portal: SubmissionPortal, rawUrl: string): boolean {
  try {
    const { pathname, searchParams } = new URL(rawUrl);
    if (portal === 'greenhouse') {
      return (
        /\/(?:confirmation|thank_you)\/?$/.test(pathname) ||
        searchParams.get('confirmation') === 'true'
      );
    }
    if (portal === 'lever') {
      return /\/(?:thanks|confirmation)\/?$/.test(pathname);
    }
    if (portal === 'ashby') {
      return /\/(?:confirmation|submitted|thank-you)\/?$/.test(pathname);
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Classify the current page's submission state locally.
 * A click, URL navigation, or filled form alone is never treated as confirmed.
 */
export function detectSubmissionState(signals: SubmissionSignals): SubmissionDetectionResult {
  const portal = detectPortal(signals.url);
  const text = (signals.text ?? '').trim();
  const titleAndText = `${signals.title ?? ''} ${text}`.trim();

  // 1. Validation errors always block confirmation, even if URL changed or text exists.
  const hasVisibleErrors =
    signals.validationErrors.some((msg) => msg.trim().length > 0) ||
    ERROR_PHRASES.some((phrase) => titleAndText.toLowerCase().includes(phrase));
  if (hasVisibleErrors) {
    return {
      state: 'validation_error',
      portal,
      reason: 'Validation errors are visible on the form. Fix them before confirming.',
    };
  }

  // 2. If the application form or submit button is still visible, it is not confirmed.
  if (signals.hasApplicationForm || signals.hasSubmitControl) {
    return {
      state: 'form_open',
      portal,
      reason: 'The application form is still open.',
    };
  }

  // 3. Clear confirmation requires BOTH no active form/submit AND explicit confirmation evidence.
  // URL navigation alone is insufficient without confirmation text or confirmation container.
  const textConfirmed = hasConfirmationText(titleAndText);
  const urlConfirmed = hasPortalConfirmationUrl(portal, signals.url);
  const containerConfirmed = Boolean(signals.confirmationSelectorsMatched);

  if (portal !== 'other' && textConfirmed && (urlConfirmed || containerConfirmed)) {
    return {
      state: 'confirmed',
      portal,
      reason: 'Submission confirmation detected on the employer page.',
    };
  }

  if (portal === 'ashby' && textConfirmed) {
    return {
      state: 'confirmed',
      portal,
      reason: 'Ashby submission confirmation detected.',
    };
  }

  // 4. Everything else (e.g. navigation without confirmation text, unknown portal, closed form)
  // is ambiguous and requires explicit manual confirmation by the candidate.
  return {
    state: 'ambiguous',
    portal,
    reason: 'Could not verify submission automatically. Confirm manually if you submitted.',
  };
}

/**
 * Build a submission payload that separates candidate-approved submitted answers
 * from unapproved drafts.
 */
export function buildSubmissionSnapshot(input: {
  approvedAnswers: Array<{ question: string; answer: string; source?: AnswerSnapshotSource }>;
  draftAnswers?: Array<{ question: string; answer: string; source?: AnswerSnapshotSource }>;
  cvVersion?: string | null;
  cvLabel?: string | null;
  confirmedAt?: number;
  source?: 'extension' | 'manual';
  followUpDays?: number | null;
  followUpAt?: number | null;
  followUpNote?: string | null;
}): ApplicationSubmissionPayload {
  const confirmedAt =
    typeof input.confirmedAt === 'number' &&
    Number.isFinite(input.confirmedAt) &&
    input.confirmedAt > 0
      ? Math.trunc(input.confirmedAt)
      : Date.now();

  const submitted: AnswerSnapshotEntry[] = input.approvedAnswers
    .filter((item) => item.question.trim() && item.answer.trim())
    .map((item) => ({
      question: item.question.trim(),
      answer: item.answer.trim(),
      status: 'submitted',
      source: item.source ?? 'manual',
    }));

  const drafts: AnswerSnapshotEntry[] = (input.draftAnswers ?? [])
    .filter((item) => item.question.trim() && item.answer.trim())
    .map((item) => ({
      question: item.question.trim(),
      answer: item.answer.trim(),
      status: 'draft',
      source: item.source ?? 'draft',
    }));

  let followUpAt: number | null = null;
  if (
    typeof input.followUpAt === 'number' &&
    Number.isFinite(input.followUpAt) &&
    input.followUpAt > 0
  ) {
    followUpAt = Math.trunc(input.followUpAt);
  } else if (
    typeof input.followUpDays === 'number' &&
    Number.isFinite(input.followUpDays) &&
    input.followUpDays > 0
  ) {
    followUpAt = confirmedAt + Math.round(input.followUpDays * 24 * 60 * 60 * 1000);
  }

  return {
    confirmedAt,
    cvVersion: input.cvVersion?.trim() ? input.cvVersion.trim() : null,
    cvLabel: input.cvLabel?.trim() ? input.cvLabel.trim() : null,
    answers: [...submitted, ...drafts],
    source: input.source ?? 'extension',
    followUpAt,
    followUpNote: input.followUpNote?.trim() ? input.followUpNote.trim() : null,
  };
}

/**
 * Tracks per-job submission state in the extension session, preventing
 * cross-job leakage on job switches and duplicate submissions on refresh/retry.
 */
export class SubmissionSessionState {
  private jobId: string | null = null;
  private cvVersion: string | null = null;
  private cvLabel: string | null = null;
  private approved = new Map<
    string,
    { question: string; answer: string; source: AnswerSnapshotSource }
  >();
  private drafts = new Map<
    string,
    { question: string; answer: string; source: AnswerSnapshotSource }
  >();
  private submittedKeys = new Set<string>();

  selectJob(jobId: string | null) {
    if (this.jobId === jobId) return;
    this.jobId = jobId;
    this.cvVersion = null;
    this.cvLabel = null;
    this.approved.clear();
    this.drafts.clear();
  }

  setCv(version: string | null, label: string | null) {
    this.cvVersion = version;
    this.cvLabel = label;
  }

  recordAnswers(
    approved: Array<{ question: string; answer: string; source: AnswerSnapshotSource }>,
    drafts: Array<{ question: string; answer: string; source: AnswerSnapshotSource }> = []
  ) {
    for (const item of approved) {
      const q = item.question.trim();
      if (!q || !item.answer.trim()) continue;
      this.drafts.delete(q);
      this.approved.set(q, { question: q, answer: item.answer.trim(), source: item.source });
    }
    for (const item of drafts) {
      const q = item.question.trim();
      if (!q || !item.answer.trim() || this.approved.has(q)) continue;
      this.drafts.set(q, { question: q, answer: item.answer.trim(), source: item.source });
    }
  }

  currentCv() {
    return { cvVersion: this.cvVersion, cvLabel: this.cvLabel };
  }

  currentAnswers() {
    return {
      approved: Array.from(this.approved.values()),
      drafts: Array.from(this.drafts.values()),
    };
  }

  dedupeKey(jobId: string, payload: ApplicationSubmissionPayload): string {
    return JSON.stringify([
      jobId,
      payload.cvVersion,
      payload.source,
      payload.answers.map((a) => [a.question, a.answer, a.status]),
    ]);
  }

  hasSubmitted(key: string): boolean {
    return this.submittedKeys.has(key);
  }

  markSubmitted(key: string) {
    this.submittedKeys.add(key);
  }
}
