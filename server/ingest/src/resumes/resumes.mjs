import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

const SCHEMA_URL = new URL('./resume-schema.json', import.meta.url);
const resumeSchema = JSON.parse(readFileSync(SCHEMA_URL, 'utf8'));

const AjvClass = Ajv.default || Ajv;
const addFormatsFn = addFormats.default || addFormats;

const ajv = new AjvClass({ strict: false, allErrors: true, validateSchema: false });
addFormatsFn(ajv);
const schemaValidator = ajv.compile(resumeSchema);

/**
 * Recursively strips empty-string optional `url` fields from a resume object
 * so `ajv-formats` URI validation does not reject blank URLs.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
export function stripEmptyOptionalUrls(value) {
  if (Array.isArray(value)) {
    return value.map((item) => stripEmptyOptionalUrls(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
        continue;
      }
      if (k === 'url' && typeof v === 'string' && v.trim() === '') {
        continue;
      }
      Object.defineProperty(out, k, {
        value: stripEmptyOptionalUrls(v),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return out;
  }
  return value;
}

/**
 * Validate a candidate resume against the JSON Resume v1.0.0 schema.
 *
 * @param {string|object} input - Raw JSON string or parsed object representing a resume.
 * @returns {object} Validated and parsed resume object.
 * @throws {Error} If input is malformed JSON or fails schema constraints.
 */
export function validateResumeJson(input) {
  let parsed;
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input);
    } catch (e) {
      throw new Error(`Invalid JSON format: ${e.message}`, { cause: e });
    }
  } else if (typeof input === 'object' && input !== null) {
    parsed = input;
  } else {
    throw new Error('Resume must be a JSON string or object');
  }

  const normalized = stripEmptyOptionalUrls(parsed);

  // Schema validation against JSON Resume v1.0.0
  const isValid = schemaValidator(normalized);
  if (!isValid && schemaValidator.errors) {
    const errorDetails = schemaValidator.errors
      .map((err) => `${err.instancePath || '/'} ${err.message}`)
      .join('; ');
    throw new Error(`JSON Resume validation failed: ${errorDetails}`);
  }

  return normalized;
}

export function getUserResumes(db, userId) {
  return db
    .prepare(
      'SELECT id, user_id, title, resume_json, is_active, created_at, updated_at FROM user_resumes WHERE user_id = ? ORDER BY is_active DESC, updated_at DESC'
    )
    .all(userId)
    .map((r) => ({
      ...r,
      resume: JSON.parse(r.resume_json),
      isActive: Boolean(r.is_active),
    }));
}

export function getActiveResume(db, userId) {
  const row = db
    .prepare(
      'SELECT id, user_id, title, resume_json, is_active, created_at, updated_at FROM user_resumes WHERE user_id = ? AND is_active = 1 LIMIT 1'
    )
    .get(userId);

  if (!row) return null;
  return {
    ...row,
    resume: JSON.parse(row.resume_json),
    isActive: true,
  };
}

export function saveUserResume(
  db,
  { userId, title = 'Master Resume', resumeJson, setActive = true }
) {
  const validated = validateResumeJson(resumeJson);
  const jsonStr = JSON.stringify(validated);
  const now = Date.now();
  const id = `res_${randomUUID()}`;

  db.transaction(() => {
    if (setActive) {
      db.prepare('UPDATE user_resumes SET is_active = 0, updated_at = ? WHERE user_id = ?').run(
        now,
        userId
      );
    }
    db.prepare(
      'INSERT INTO user_resumes (id, user_id, title, resume_json, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, userId, title, jsonStr, setActive ? 1 : 0, now, now);
  })();

  return {
    id,
    userId,
    title,
    resume: validated,
    isActive: setActive,
    createdAt: now,
    updatedAt: now,
  };
}

export function setActiveResume(db, { userId, resumeId }) {
  const now = Date.now();
  let updated = false;

  db.transaction(() => {
    db.prepare('UPDATE user_resumes SET is_active = 0, updated_at = ? WHERE user_id = ?').run(
      now,
      userId
    );
    const res = db
      .prepare('UPDATE user_resumes SET is_active = 1, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(now, resumeId, userId);
    updated = res.changes > 0;
  })();

  return updated;
}

export function updateUserResume(db, { userId, resumeId, title, resumeJson }) {
  const existing = db
    .prepare(
      'SELECT id, title, resume_json, is_active FROM user_resumes WHERE id = ? AND user_id = ?'
    )
    .get(resumeId, userId);

  if (!existing) return null;

  let validated;
  let jsonStr;

  if (resumeJson !== undefined) {
    validated = validateResumeJson(resumeJson);
    jsonStr = JSON.stringify(validated);
  } else {
    validated = JSON.parse(existing.resume_json);
    jsonStr = existing.resume_json;
  }

  const finalTitle =
    title !== undefined && typeof title === 'string'
      ? title.trim() || existing.title
      : existing.title;
  const now = Date.now();

  db.prepare(
    'UPDATE user_resumes SET title = ?, resume_json = ?, updated_at = ? WHERE id = ? AND user_id = ?'
  ).run(finalTitle, jsonStr, now, resumeId, userId);

  return {
    id: existing.id,
    userId,
    title: finalTitle,
    resume: validated,
    isActive: Boolean(existing.is_active),
    updatedAt: now,
  };
}

export function deleteUserResume(db, { userId, resumeId }) {
  const res = db
    .prepare('DELETE FROM user_resumes WHERE id = ? AND user_id = ?')
    .run(resumeId, userId);
  return res.changes > 0;
}
