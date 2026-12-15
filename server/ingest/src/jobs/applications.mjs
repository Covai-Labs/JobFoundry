import { randomUUID } from 'node:crypto';

const VALID_ANSWER_STATUSES = new Set(['submitted', 'draft']);
const VALID_ANSWER_SOURCES = new Set(['draft', 'saved', 'manual', 'autofill']);
const VALID_SUBMISSION_SOURCES = new Set(['extension', 'manual']);

/**
 * Normalize and validate a candidate answer snapshot array.
 * Explicitly separates submitted candidate-approved answers from unsubmitted drafts.
 */
export function normalizeApplicationAnswers(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    const err = new Error('answers must be an array');
    err.statusCode = 400;
    throw err;
  }

  const normalized = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      const err = new Error('Each answer entry must be an object');
      err.statusCode = 400;
      throw err;
    }
    const question = typeof item.question === 'string' ? item.question.trim() : '';
    const answer = typeof item.answer === 'string' ? item.answer.trim() : '';
    if (!question || !answer) continue;

    const status = item.status === 'draft' ? 'draft' : 'submitted';
    if (!VALID_ANSWER_STATUSES.has(status)) {
      const err = new Error('Invalid answer status');
      err.statusCode = 400;
      throw err;
    }

    const source = VALID_ANSWER_SOURCES.has(item.source) ? item.source : 'manual';
    normalized.push({
      question: question.slice(0, 500),
      answer: answer.slice(0, 5000),
      status,
      source,
    });
    if (normalized.length >= 100) break;
  }
  return normalized;
}

/**
 * Parse a millisecond timestamp or ISO date string into a finite positive integer ms.
 */
export function parseTimestamp(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value > 0) return Math.trunc(value);
  } else if (typeof value === 'string') {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 0) return Math.trunc(asNum);
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed);
  }
  const err = new Error('Invalid timestamp value');
  err.statusCode = 400;
  throw err;
}

function serializeRow(row) {
  if (!row) return null;
  let answers = [];
  try {
    const parsed = JSON.parse(row.answers_json || '[]');
    if (Array.isArray(parsed)) answers = parsed;
  } catch {
    answers = [];
  }
  return {
    id: row.id,
    job_id: row.job_id,
    confirmed_at: row.confirmed_at,
    cv_version: row.cv_version ?? null,
    cv_label: row.cv_label ?? null,
    answers,
    source: row.source || 'extension',
    follow_up_at: row.follow_up_at ?? null,
    follow_up_note: row.follow_up_note ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function getApplicationSubmission(db, { userId, jobId }) {
  const row = db
    .prepare('SELECT * FROM application_submissions WHERE user_id = ? AND job_id = ?')
    .get(userId, jobId);
  return serializeRow(row);
}

/**
 * Upsert an application submission record for (userId, jobId) and mark the
 * existing tracked job as 'applied'. Idempotent on refresh/retry.
 */
export function confirmApplicationSubmission(
  db,
  {
    userId,
    jobId,
    confirmedAt,
    cvVersion = null,
    cvLabel = null,
    answers = [],
    source = 'extension',
    followUpAt = null,
    followUpNote = null,
    advanceFurthestStage,
  }
) {
  const now = Date.now();
  const resolvedConfirmedAt = parseTimestamp(confirmedAt, now);
  const resolvedFollowUpAt =
    followUpAt === null || followUpAt === '' ? null : parseTimestamp(followUpAt, null);
  const resolvedSource = VALID_SUBMISSION_SOURCES.has(source) ? source : 'extension';
  const normalizedAnswers = normalizeApplicationAnswers(answers);
  const cleanCvVersion =
    typeof cvVersion === 'string' && cvVersion.trim() ? cvVersion.trim().slice(0, 120) : null;
  const cleanCvLabel =
    typeof cvLabel === 'string' && cvLabel.trim() ? cvLabel.trim().slice(0, 200) : null;
  const cleanFollowUpNote =
    typeof followUpNote === 'string' && followUpNote.trim()
      ? followUpNote.trim().slice(0, 500)
      : null;

  const isMultiTenant = Boolean(userId && userId !== 'legacy-admin' && userId !== 'dev-user');

  const tx = db.transaction(() => {
    const existing = db
      .prepare(
        'SELECT id, created_at FROM application_submissions WHERE user_id = ? AND job_id = ?'
      )
      .get(userId, jobId);

    const id = existing?.id || randomUUID();
    const createdAt = existing?.created_at || now;

    if (existing) {
      db.prepare(
        `UPDATE application_submissions
         SET confirmed_at = ?, cv_version = ?, cv_label = ?, answers_json = ?,
             source = ?, follow_up_at = ?, follow_up_note = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        resolvedConfirmedAt,
        cleanCvVersion,
        cleanCvLabel,
        JSON.stringify(normalizedAnswers),
        resolvedSource,
        resolvedFollowUpAt,
        cleanFollowUpNote,
        now,
        id
      );
    } else {
      db.prepare(
        `INSERT INTO application_submissions
         (id, user_id, job_id, confirmed_at, cv_version, cv_label, answers_json, source, follow_up_at, follow_up_note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        userId,
        jobId,
        resolvedConfirmedAt,
        cleanCvVersion,
        cleanCvLabel,
        JSON.stringify(normalizedAnswers),
        resolvedSource,
        resolvedFollowUpAt,
        cleanFollowUpNote,
        createdAt,
        now
      );
    }

    if (!existing) {
      if (isMultiTenant) {
        const currentRow = db
          .prepare('SELECT furthest_stage FROM user_jobs WHERE job_id = ? AND user_id = ?')
          .get(jobId, userId);
        const nextFurthest = advanceFurthestStage
          ? advanceFurthestStage(currentRow?.furthest_stage ?? null, 'applied')
          : 'applied';
        db.prepare(
          "UPDATE user_jobs SET status = 'applied', furthest_stage = ?, updated_at = ? WHERE job_id = ? AND user_id = ?"
        ).run(nextFurthest, now, jobId, userId);
      } else {
        db.prepare("UPDATE jobs SET status = 'applied', updated_at = ? WHERE id = ?").run(
          now,
          jobId
        );
      }
    }

    return getApplicationSubmission(db, { userId, jobId });
  });

  return tx();
}

/**
 * Correct/update an existing application submission record without creating duplicates.
 */
export function updateApplicationSubmission(db, { userId, jobId, patch }) {
  const existing = db
    .prepare('SELECT * FROM application_submissions WHERE user_id = ? AND job_id = ?')
    .get(userId, jobId);
  if (!existing) {
    const err = new Error('Application submission record not found');
    err.statusCode = 404;
    throw err;
  }

  const now = Date.now();
  const confirmedAt =
    patch.confirmedAt !== undefined
      ? parseTimestamp(patch.confirmedAt, existing.confirmed_at)
      : existing.confirmed_at;
  const cvVersion =
    patch.cvVersion !== undefined
      ? typeof patch.cvVersion === 'string' && patch.cvVersion.trim()
        ? patch.cvVersion.trim().slice(0, 120)
        : null
      : existing.cv_version;
  const cvLabel =
    patch.cvLabel !== undefined
      ? typeof patch.cvLabel === 'string' && patch.cvLabel.trim()
        ? patch.cvLabel.trim().slice(0, 200)
        : null
      : existing.cv_label;
  const answersJson =
    patch.answers !== undefined
      ? JSON.stringify(normalizeApplicationAnswers(patch.answers))
      : existing.answers_json;
  const followUpAt =
    patch.followUpAt !== undefined
      ? patch.followUpAt === null || patch.followUpAt === ''
        ? null
        : parseTimestamp(patch.followUpAt, null)
      : existing.follow_up_at;
  const followUpNote =
    patch.followUpNote !== undefined
      ? typeof patch.followUpNote === 'string' && patch.followUpNote.trim()
        ? patch.followUpNote.trim().slice(0, 500)
        : null
      : existing.follow_up_note;

  db.prepare(
    `UPDATE application_submissions
     SET confirmed_at = ?, cv_version = ?, cv_label = ?, answers_json = ?,
         follow_up_at = ?, follow_up_note = ?, updated_at = ?
     WHERE id = ?`
  ).run(confirmedAt, cvVersion, cvLabel, answersJson, followUpAt, followUpNote, now, existing.id);

  return getApplicationSubmission(db, { userId, jobId });
}
