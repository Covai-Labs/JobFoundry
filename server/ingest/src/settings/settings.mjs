/**
 * Settings management service for JobFoundry.
 * Provides SQLite persistence (seeded from .env on first boot) and secure secret masking.
 * Precedence: user_settings → system_settings (seeded from env on first boot) → code default.
 */

export const SENSITIVE_KEYS = new Set([
  'default_llm_api_key',
  'scorer_api_key',
  'tailor_api_key',
  'copilot_api_key',
  'opik_api_key',
  'langfuse_public_key',
  'langfuse_secret_key',
  'langsmith_api_key',
]);

export const OBSERVABILITY_KEYS = new Set([
  'observability_provider',
  'opik_enabled',
  'opik_project_name',
  'opik_api_key',
  'opik_workspace',
  'opik_url_override',
  'langfuse_enabled',
  'langfuse_public_key',
  'langfuse_secret_key',
  'langfuse_host',
  'langsmith_enabled',
  'langsmith_api_key',
  'langsmith_project',
  'langsmith_endpoint',
]);

export const DEFAULT_COPILOT_SYSTEM_PROMPT =
  'You are an articulate candidate ghost writer and career strategist drafting job application content grounded strictly in the candidate master resume.';

export const DEFAULT_OUTREACH_PROMPT =
  'Generate high-converting recruiter outreach messages adhering to strict character budgets: Free Tier connection note (<200 chars), Premium Tier note (<300 chars), and a 150-220 word InMail referencing 1-2 real resume projects.';

export const DEFAULT_QA_PROMPT =
  'Answer the job application screening question directly and factually using candidate experience. Use STAR principles for situational questions.';

export const DEFAULT_COVER_LETTER_PROMPT =
  'Craft a clean 3-paragraph tailored cover letter: 1) Hook & functional alignment; 2) Core proof points from resume solving JD problems; 3) Forward-looking closing. Banning all generic AI cliches.';

export const DEFAULT_TAILOR_STRATEGY_PROMPT =
  'Formulate a coherent tailoring strategy for the candidate matching the target job description. Tailor only the professional label (headline/title) and the main summary paragraph aiming for under 100 words (3-4 sentences). Retain high-signaling education if present. Return target_narrative, priority_keywords, section_rules, red_lines, label, and summary without inventing facts.';

export const DEFAULT_TAILOR_WORK_PROMPT =
  'Tailor only the summary and highlights for each work item to align with the target role. Do not change company names, positions, dates, locations, urls, or order. Do not invent unsupported responsibilities or achievements. Apply tiered highlight limits based on recency and ranked merit: retain 4 to 6 high-impact highlights for flagship roles while strictly omitting low-signal or routine tasks, and condense older roles to 1 to 2 highlights.';

export const DEFAULT_TAILOR_PROJECTS_PROMPT =
  'Select 2 to 4 projects most relevant to the target job description. Keep project names verbatim. Refocus and tailor project descriptions to align with the target role problem domain. Rewrite, focus, and prioritize highlights (max 3) emphasizing technical choices, quantifiable impact, and relevance. Curate and prioritize keywords (max 6) without inventing unsupported technologies. In sequential cascade mode, ensure projects complement work experience without repeating identical accomplishments.';

export const DEFAULT_TAILOR_QUALIFICATIONS_PROMPT =
  'Tailor candidate qualifications (skills, certificates, education) without inventing facts. Regroup skills into 4 to 6 high-impact categories with 3 to 8 keywords representing the most relevant tools. Select only relevant certificates. Preserve education metadata.';

export const DEFAULT_TAILOR_MONOLITHIC_PROMPT =
  'Tailor the complete resume strictly grounded in the master resume to align with the target job description. Retain factual integrity, preserve all dates, employers, degrees, and positions. Do not invent facts or metrics. Craft a cohesive headline, summary, aligned work bullets applying ranked merit and anti-dilution (4 to 6 highlights for flagship/recent roles, 5 to 7 if only 1-2 roles exist, condensed older roles), selected relevant projects with refocused descriptions, highlights, and keywords, and prioritized skills.';

export const DEFAULT_TAILOR_FINAL_CHECK_PROMPT =
  'Act as a strict Resume Quality Auditor and Fact-Checker. Compare the tailored resume against the master resume and custom instructions. Verify zero hallucination, enforce language and style guidelines (e.g., British English, no em dashes), ensure project highlights and work bullets complement each other, and verify all formatting rules.';

export const DEFAULT_PROMPT_TEMPLATES = {
  copilot_system_prompt_template: DEFAULT_COPILOT_SYSTEM_PROMPT,
  copilot_outreach_prompt_template: DEFAULT_OUTREACH_PROMPT,
  copilot_qa_prompt_template: DEFAULT_QA_PROMPT,
  copilot_cover_letter_prompt_template: DEFAULT_COVER_LETTER_PROMPT,
  tailor_prompt_strategy_and_basics: DEFAULT_TAILOR_STRATEGY_PROMPT,
  tailor_prompt_work: DEFAULT_TAILOR_WORK_PROMPT,
  tailor_prompt_projects: DEFAULT_TAILOR_PROJECTS_PROMPT,
  tailor_prompt_qualifications: DEFAULT_TAILOR_QUALIFICATIONS_PROMPT,
  tailor_prompt_monolithic: DEFAULT_TAILOR_MONOLITHIC_PROMPT,
  tailor_prompt_final_check: DEFAULT_TAILOR_FINAL_CHECK_PROMPT,
};

export const SETTINGS_METADATA = {
  default_llm_provider: {
    env: 'DEFAULT_LLM_PROVIDER',
    default: 'openrouter',
    type: 'string',
  },
  default_llm_model: {
    env: ['DEFAULT_MODEL', 'DEFAULT_LLM_MODEL'],
    default: 'openrouter/openrouter/free',
    type: 'string',
  },
  default_llm_api_key: {
    env: ['OPENROUTER_API_KEY', 'OPENAI_API_KEY'],
    default: '',
    type: 'string',
    secret: true,
  },
  default_llm_api_base: {
    env: ['OPENROUTER_API_BASE', 'OPENAI_BASE_URL'],
    default: '',
    type: 'string',
  },
  gateway_connection_id: {
    env: 'GATEWAY_CONNECTION_ID',
    default: 'conn_builtin_openrouter',
    type: 'string',
  },
  scorer_connection_id: {
    env: 'SCORER_CONNECTION_ID',
    default: 'conn_builtin_openrouter',
    type: 'string',
  },
  tailor_connection_id: {
    env: 'TAILOR_CONNECTION_ID',
    default: 'conn_builtin_openrouter',
    type: 'string',
  },
  copilot_connection_id: {
    env: 'COPILOT_CONNECTION_ID',
    default: 'conn_builtin_openrouter',
    type: 'string',
  },
  scorer_inherit_default: {
    env: null,
    default: true,
    type: 'boolean',
  },
  scorer_inherit_model: {
    env: null,
    default: true,
    type: 'boolean',
  },
  tailor_inherit_default: {
    env: null,
    default: true,
    type: 'boolean',
  },
  tailor_inherit_model: {
    env: null,
    default: true,
    type: 'boolean',
  },
  copilot_inherit_default: {
    env: null,
    default: true,
    type: 'boolean',
  },
  scorer_model: {
    env: 'SCORER_MODEL',
    default: 'openrouter/google/gemini-2.0-flash-exp:free',
    type: 'string',
  },
  scorer_provider: {
    env: 'SCORER_PROVIDER',
    default: 'openrouter',
    type: 'string',
  },
  scorer_api_key: {
    env: ['OPENROUTER_API_KEY', 'SCORER_API_KEY', 'OPENAI_API_KEY'],
    default: '',
    type: 'string',
    secret: true,
  },
  scorer_api_base: {
    env: ['OPENROUTER_API_BASE', 'SCORER_API_BASE'],
    default: '',
    type: 'string',
  },
  scorer_threshold: {
    env: 'SCORER_THRESHOLD',
    default: 75,
    type: 'number',
  },
  repost_threshold_days: {
    env: 'REPOST_THRESHOLD_DAYS',
    default: 45,
    type: 'number',
  },
  worker_enabled: {
    env: 'WORKER_ENABLED',
    default: true,
    type: 'boolean',
  },
  worker_poll_interval_seconds: {
    env: 'WORKER_POLL_INTERVAL_SECONDS',
    default: 10,
    type: 'number',
  },
  tailor_model: {
    env: 'TAILOR_MODEL',
    default: 'openrouter/google/gemini-2.0-flash-exp:free',
    type: 'string',
  },
  tailor_provider: {
    env: 'TAILOR_PROVIDER',
    default: 'openrouter',
    type: 'string',
  },
  tailor_api_key: {
    env: ['OPENAI_API_KEY', 'OPENROUTER_API_KEY'],
    default: '',
    type: 'string',
    secret: true,
  },
  tailor_api_base: {
    env: ['OPENAI_BASE_URL', 'OPENAI_API_BASE', 'OPENROUTER_API_BASE'],
    default: '',
    type: 'string',
  },
  tailor_theme: {
    env: 'DEFAULT_THEME',
    default: 'jsonresume-theme-folio',
    type: 'string',
  },
  tailor_page_mode: {
    env: 'DEFAULT_PAGE_MODE',
    default: 'single',
    type: 'string',
  },
  tailor_timeout_seconds: {
    env: 'TAILOR_TIMEOUT_SECONDS',
    default: 900,
    type: 'number',
  },
  tailor_style: {
    env: 'TAILOR_STYLE',
    default: '',
    type: 'string',
  },
  tailor_pipeline_mode: {
    env: 'TAILOR_PIPELINE_MODE',
    default: 'sequential',
    type: 'string',
  },
  tailor_instructions: {
    env: 'TAILOR_INSTRUCTIONS',
    default: '',
    type: 'string',
  },
  tailor_enable_final_check: {
    env: 'TAILOR_ENABLE_FINAL_CHECK',
    default: false,
    type: 'boolean',
  },
  tailor_final_check_model: {
    env: 'TAILOR_FINAL_CHECK_MODEL',
    default: '',
    type: 'string',
  },
  tailor_prompt_strategy_and_basics: {
    env: null,
    default: DEFAULT_TAILOR_STRATEGY_PROMPT,
    type: 'string',
  },
  tailor_prompt_work: {
    env: null,
    default: DEFAULT_TAILOR_WORK_PROMPT,
    type: 'string',
  },
  tailor_prompt_projects: {
    env: null,
    default: DEFAULT_TAILOR_PROJECTS_PROMPT,
    type: 'string',
  },
  tailor_prompt_qualifications: {
    env: null,
    default: DEFAULT_TAILOR_QUALIFICATIONS_PROMPT,
    type: 'string',
  },
  tailor_prompt_monolithic: {
    env: null,
    default: DEFAULT_TAILOR_MONOLITHIC_PROMPT,
    type: 'string',
  },
  tailor_prompt_final_check: {
    env: null,
    default: DEFAULT_TAILOR_FINAL_CHECK_PROMPT,
    type: 'string',
  },
  copilot_inherit_model: {
    env: null,
    default: true,
    type: 'boolean',
  },
  copilot_model: {
    env: 'COPILOT_MODEL',
    default: '',
    type: 'string',
  },
  copilot_provider: {
    env: 'COPILOT_PROVIDER',
    default: '',
    type: 'string',
  },
  copilot_api_key: {
    env: 'COPILOT_API_KEY',
    default: '',
    type: 'string',
    secret: true,
  },
  copilot_api_base: {
    env: 'COPILOT_API_BASE',
    default: '',
    type: 'string',
  },
  copilot_stop_slop_enabled: {
    env: null,
    default: true,
    type: 'boolean',
  },
  copilot_constraints: {
    env: null,
    default: '',
    type: 'string',
  },
  copilot_system_prompt_template: {
    env: null,
    default: DEFAULT_COPILOT_SYSTEM_PROMPT,
    type: 'string',
  },
  copilot_outreach_prompt_template: {
    env: null,
    default: DEFAULT_OUTREACH_PROMPT,
    type: 'string',
  },
  copilot_qa_prompt_template: {
    env: null,
    default: DEFAULT_QA_PROMPT,
    type: 'string',
  },
  copilot_cover_letter_prompt_template: {
    env: null,
    default: DEFAULT_COVER_LETTER_PROMPT,
    type: 'string',
  },
  observability_provider: {
    env: 'OBSERVABILITY_PROVIDER',
    default: 'opik',
    type: 'string',
  },
  opik_enabled: {
    env: null,
    default: false,
    type: 'boolean',
  },
  opik_project_name: {
    env: 'OPIK_PROJECT_NAME',
    default: 'jobfoundry',
    type: 'string',
  },
  opik_api_key: {
    env: 'OPIK_API_KEY',
    default: '',
    type: 'string',
    secret: true,
  },
  opik_workspace: {
    env: 'OPIK_WORKSPACE',
    default: '',
    type: 'string',
  },
  opik_url_override: {
    env: 'OPIK_URL_OVERRIDE',
    default: '',
    type: 'string',
  },
  langfuse_enabled: {
    env: null,
    default: false,
    type: 'boolean',
  },
  langfuse_public_key: {
    env: 'LANGFUSE_PUBLIC_KEY',
    default: '',
    type: 'string',
    secret: true,
  },
  langfuse_secret_key: {
    env: 'LANGFUSE_SECRET_KEY',
    default: '',
    type: 'string',
    secret: true,
  },
  langfuse_host: {
    env: 'LANGFUSE_HOST',
    default: 'https://cloud.langfuse.com',
    type: 'string',
  },
  langsmith_enabled: {
    env: null,
    default: false,
    type: 'boolean',
  },
  langsmith_api_key: {
    env: 'LANGSMITH_API_KEY',
    default: '',
    type: 'string',
    secret: true,
  },
  langsmith_project: {
    env: 'LANGSMITH_PROJECT',
    default: 'jobfoundry',
    type: 'string',
  },
  langsmith_endpoint: {
    env: 'LANGSMITH_ENDPOINT',
    default: 'https://api.smith.langchain.com',
    type: 'string',
  },
  theme_color_mode: {
    env: null,
    default: 'system',
    type: 'string',
  },
  theme_accent: {
    env: null,
    default: 'indigo',
    type: 'string',
  },
};

/**
 * Operator-trusted origins for local/internal LLM gateways (e.g. the bundled
 * a local Ollama at :11434).
 *
 * SSRF protection is now connection-time IP-range blocking (see
 * security/ssrf.mjs): any api_base host that resolves to a public IP is
 * allowed, and only these explicitly operator-configured origins are exempt
 * from the private/loopback/link-local blocklist so self-hosted deployments
 * keep working. Extend at runtime via the ALLOWED_LLM_BASES env var
 * (comma-separated origins, e.g. "https://my-proxy.internal,http://localhost:11434").
 */
export function getTrustedApiBaseOrigins(env = process.env) {
  const tailorPort = env.TAILOR_PORT || 8081;
  const defaults = [
    'http://127.0.0.1:11434',
    'http://localhost:11434',
    'http://127.0.0.1:8081',
    'http://localhost:8081',
    `http://127.0.0.1:${tailorPort}`,
    `http://localhost:${tailorPort}`,
  ];

  const sources = (env.ALLOWED_LLM_BASES || '')
    .split(',')
    .map((s) => {
      const trimmed = s.trim();
      if (!trimmed) return null;
      try {
        // Parse through URL so default ports are canonicalized (e.g. :443 → dropped)
        return new URL(trimmed).origin;
      } catch {
        return null; // skip malformed entries silently
      }
    })
    .filter(Boolean);

  return new Set([...defaults, ...sources]);
}

/**
 * Validates the shape of an API base URL at write time:
 * must be a string, http/https scheme, and free of embedded credentials.
 *
 * Note: IP-range / SSRF enforcement happens at connection time
 * (security/ssrf.mjs::assertSafeOutboundUrl) to avoid a DNS-rebinding window
 * between validation and request. scheme + credentials are still rejected here
 * because they are structural and can never be valid for any deployment.
 *
 * @param {string} val - The URL to validate.
 */
export function validateApiBase(val) {
  if (val === undefined || val === null || val === '') return;
  if (typeof val !== 'string') {
    throw new Error('API base URL must be a string');
  }
  if (!val.trim()) return;
  let parsed;
  try {
    parsed = new URL(val.trim());
  } catch {
    throw new Error(`Invalid URL: "${val}"`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`API base URL must use http or https scheme, got "${parsed.protocol}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('API base URL must not contain credentials (user:pass@host)');
  }
}

/**
 * Masks a secret string for safe client display.
 */
export function maskSecret(val) {
  if (!val || typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (trimmed.length <= 8) return '••••••••';
  const prefix = trimmed.slice(0, Math.min(6, Math.floor(trimmed.length / 3)));
  const suffix = trimmed.slice(-Math.min(4, Math.floor(trimmed.length / 4)));
  return `${prefix}••••••••${suffix}`;
}

/**
 * Checks if a value appears to be a masked placeholder.
 */
export function isMaskedSecret(val) {
  return typeof val === 'string' && val.includes('••••');
}

/**
 * Resolves an environment variable fallback value.
 */
function getEnvValue(envKey, env = process.env) {
  if (!envKey) return undefined;
  if (Array.isArray(envKey)) {
    for (const k of envKey) {
      if (env[k] !== undefined && env[k] !== '') {
        return env[k];
      }
    }
    return undefined;
  }
  return env[envKey];
}

/**
 * Coerces raw string value from SQLite / env into target schema type.
 */
function coerceValue(val, type) {
  if (val === undefined || val === null) return val;
  if (type === 'number') {
    const num = Number(val);
    return isNaN(num) ? 0 : num;
  }
  if (type === 'boolean') {
    if (typeof val === 'boolean') return val;
    return String(val).toLowerCase() === 'true' || val === '1' || val === 1;
  }
  return String(val);
}

/**
 * Reads all key/value rows for a single user.
 * @param {import('better-sqlite3').Database} db
 * @param {string|null} userId
 */
function getUserSettings(db, userId) {
  if (!userId) return new Map();
  try {
    const rows = db
      .prepare('SELECT key, value, updated_at FROM user_settings WHERE user_id = ?')
      .all(userId);
    return new Map(rows.map((r) => [r.key, r]));
  } catch (err) {
    // user_settings table may be absent on very old DBs before migration
    if (String(err?.message || '').includes('no such table')) return new Map();
    throw err;
  }
}

const ENV_SEEDED_KEYS_SETTING = '_env_seeded_keys';

/**
 * Seeds `system_settings` from environment variables on first boot only.
 * Existing DB rows are never overwritten (`INSERT OR IGNORE`), and keys that
 * have already been seeded once are tracked in `_env_seeded_keys` so clearing
 * a setting in the UI will not be re-seeded from `.env` on subsequent restarts.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {object} [env=process.env]
 * @returns {string[]} Keys newly seeded from env
 */
export function seedSystemSettingsFromEnv(db, env = process.env) {
  const hasSystemSettings = Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='system_settings'").get()
  );
  if (!hasSystemSettings) return [];

  const newlySeeded = [];
  const now = Date.now();

  const selectMarker = db.prepare('SELECT value FROM system_settings WHERE key = ?');
  const insertIfMissing = db.prepare(
    'INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)'
  );
  const upsertMarker = db.prepare(`
    INSERT INTO system_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `);

  const COMPATIBLE_OPENAI_BASE_PROVIDERS = new Set(['openai', 'custom', 'ollama']);
  const OPENAI_BASE_ENV_KEYS = new Set(['OPENAI_BASE_URL', 'OPENAI_API_BASE']);

  const seedTx = db.transaction(() => {
    let seededList = [];
    const markerRow = selectMarker.get(ENV_SEEDED_KEYS_SETTING);
    if (markerRow?.value) {
      try {
        const parsed = JSON.parse(markerRow.value);
        if (Array.isArray(parsed)) seededList = parsed;
      } catch {
        seededList = [];
      }
    }
    const seededKeys = new Set(seededList);
    const metadataMap = new Map(Object.entries(SETTINGS_METADATA));
    let markerDirty = false;

    const getEffectiveProviderForBase = (providerKey) => {
      const row = selectMarker.get(providerKey);
      if (row?.value) return String(row.value).trim().toLowerCase();
      const spec = metadataMap.get(providerKey);
      const envVal = spec?.env ? getEnvValue(spec.env, env) : undefined;
      if (envVal) return String(envVal).trim().toLowerCase();
      return String(spec?.default || 'openrouter')
        .trim()
        .toLowerCase();
    };

    for (const [key, spec] of metadataMap.entries()) {
      if (!spec.env || seededKeys.has(key)) continue;

      let envVal;
      if (key === 'default_llm_api_base' || key === 'tailor_api_base') {
        const providerKey = key === 'tailor_api_base' ? 'tailor_provider' : 'default_llm_provider';
        const provider = getEffectiveProviderForBase(providerKey);
        const candidates = Array.isArray(spec.env) ? spec.env : [spec.env];
        const allowedCandidates = COMPATIBLE_OPENAI_BASE_PROVIDERS.has(provider)
          ? candidates
          : candidates.filter((k) => !OPENAI_BASE_ENV_KEYS.has(k));
        envVal = getEnvValue(allowedCandidates, env);
      } else {
        envVal = getEnvValue(spec.env, env);
      }

      if (envVal !== undefined && envVal !== '') {
        const res = insertIfMissing.run(key, String(envVal), now);
        if (res.changes > 0) {
          newlySeeded.push(key);
        }
      }
      seededKeys.add(key);
      markerDirty = true;
    }

    if (markerDirty) {
      upsertMarker.run(ENV_SEEDED_KEYS_SETTING, JSON.stringify([...seededKeys]), now);
    }
  });

  seedTx();
  return newlySeeded;
}

/**
 * Reads all effective settings from SQLite, falling back to code defaults.
 * Precedence for an authenticated user: user_settings → system_settings (seeded from env on first boot) → default.
 * @param {import('better-sqlite3').Database} db
 * @param {object} [options]
 * @param {string} [options.userId] - authenticated user id to resolve per-user settings
 * @param {boolean} [options.maskSecrets=true]
 * @returns {{ settings: Record<string, any>, meta: Record<string, any> }} Effective settings and provenance metadata.
 */
export function getAllSettings(db, { userId = null, isAdmin = true, maskSecrets = true } = {}) {
  const dbRows = db.prepare('SELECT key, value, updated_at FROM system_settings').all();
  const dbMap = new Map(dbRows.map((r) => [r.key, r]));
  const userSettings = getUserSettings(db, userId);

  const result = {};
  const meta = {};

  for (const [key, spec] of Object.entries(SETTINGS_METADATA)) {
    if (OBSERVABILITY_KEYS.has(key) && !isAdmin) {
      result[key] = spec.secret ? '' : spec.default;
      meta[key] = {
        source: 'default',
        hasCustomKey: false,
        updatedAt: null,
        type: spec.type,
        secret: Boolean(spec.secret),
      };
      continue;
    }

    // BYOK isolation: a registered user without a user-scoped value for a
    // secret key gets an empty value with no system/env masked fragment (or
    // source) surfaced — the shared platform key is never presented to them.
    if (
      !OBSERVABILITY_KEYS.has(key) &&
      spec.secret &&
      userId &&
      isRegisteredUser(db, userId) &&
      !userSettings.has(key)
    ) {
      result[key] = '';
      meta[key] = {
        source: 'default',
        hasCustomKey: false,
        updatedAt: null,
        type: spec.type,
        secret: true,
      };
      continue;
    }

    let rawVal;
    let source;
    let updatedAt = null;

    if (OBSERVABILITY_KEYS.has(key)) {
      if (dbMap.has(key)) {
        rawVal = dbMap.get(key).value;
        updatedAt = dbMap.get(key).updated_at;
        source = 'system';
      } else if (userSettings.has(key)) {
        rawVal = userSettings.get(key).value;
        updatedAt = userSettings.get(key).updated_at;
        source = 'user';
      } else {
        rawVal = spec.default;
        source = 'default';
      }
    } else if (userSettings.has(key)) {
      rawVal = userSettings.get(key).value;
      updatedAt = userSettings.get(key).updated_at;
      source = 'user';
    } else if (dbMap.has(key)) {
      rawVal = dbMap.get(key).value;
      updatedAt = dbMap.get(key).updated_at;
      source = 'system';
    } else {
      rawVal = spec.default;
      source = 'default';
    }

    const coerced = coerceValue(rawVal, spec.type);
    const hasValue = spec.secret ? Boolean(coerced && String(coerced).trim().length > 0) : true;

    if (spec.secret && maskSecrets) {
      result[key] = maskSecret(coerced);
    } else {
      result[key] = coerced;
    }

    meta[key] = {
      source,
      hasCustomKey: hasValue,
      updatedAt,
      type: spec.type,
      secret: Boolean(spec.secret),
    };
  }

  return { settings: result, meta };
}

/**
 * Resolves a single effective setting and the layer it came from.
 * Precedence: user_settings → system_settings (seeded from env on first boot) → default.
 * Used by call sites that need to distinguish operator-trusted values from
 * user-supplied ones (e.g. SSRF strictness for api_base).
 * @returns {{ value: any, source: 'user'|'system'|'default' }}
 */
export function getEffectiveSettingWithSource(db, key, { userId = null } = {}) {
  const spec = SETTINGS_METADATA[key];
  if (!spec) return { value: undefined, source: 'default' };

  const userSettings = getUserSettings(db, userId);
  if (userSettings.has(key)) {
    const row = userSettings.get(key);
    if (row.value !== undefined) {
      if (spec.secret) {
        if (row.value !== '' && !isMaskedSecret(row.value)) {
          return { value: coerceValue(row.value, spec.type), source: 'user' };
        }
      } else {
        return { value: coerceValue(row.value, spec.type), source: 'user' };
      }
    }
  }

  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key);
  if (row && row.value !== undefined) {
    if (spec.secret) {
      if (row.value !== '' && !isMaskedSecret(row.value)) {
        return { value: coerceValue(row.value, spec.type), source: 'system' };
      }
    } else {
      return { value: coerceValue(row.value, spec.type), source: 'system' };
    }
  }

  return { value: coerceValue(spec.default, spec.type), source: 'default' };
}

/**
 * Returns a single effective setting value (unmasked) for internal service execution.
 * @param {import('better-sqlite3').Database} db
 * @param {string} key
 * @param {object} [env=process.env]
 * @param {string} [userId] - authenticated user id; per-user value wins when present
 */
export function getEffectiveSetting(db, key, env = process.env, userId = null) {
  return getEffectiveSettingWithSource(db, key, { userId, env }).value;
}

/**
 * Returns true when the given userId refers to a real registered user row.
 * Synthetic identities (legacy-admin, dev-user) are treated as operators and
 * continue to manage operator-level system_settings.
 */
export function isRegisteredUser(db, userId) {
  if (!userId) return false;
  try {
    return Boolean(db.prepare('SELECT id FROM users WHERE id = ?').get(userId));
  } catch (err) {
    // Pre-migration DBs without a users table have no registered identities
    if (String(err?.message || '').includes('no such table')) return false;
    throw err;
  }
}

/**
 * Updates settings in SQLite.
 * Real (registered) users write to user_settings; operator identities
 * (legacy-admin/dev-user) write to system_settings.
 * Preserves existing secrets if user passes masked value or empty string.
 */
export function updateSettings(db, newValues = {}, userId = null, { isAdmin = true } = {}) {
  const now = Date.now();
  const table = isRegisteredUser(db, userId) ? 'user_settings' : 'system_settings';

  const hasObservabilityWrite = Object.keys(newValues || {}).some((k) => OBSERVABILITY_KEYS.has(k));
  if (hasObservabilityWrite && !isAdmin) {
    throw new Error('administrator access required to update observability settings');
  }

  const upsertUserSetting = db.prepare(`
          INSERT INTO user_settings (user_id, key, value, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id, key) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at
        `);
  const upsertSystemSetting = db.prepare(`
          INSERT INTO system_settings (key, value, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at
        `);
  const deleteUserKey = db.prepare('DELETE FROM user_settings WHERE user_id = ? AND key = ?');
  const deleteSystemKey = db.prepare('DELETE FROM system_settings WHERE key = ?');

  const updateTx = db.transaction((entries) => {
    if (hasObservabilityWrite && userId && isRegisteredUser(db, userId)) {
      const legacyRows = db
        .prepare(
          `SELECT key, value, updated_at FROM user_settings WHERE user_id = ? AND key IN (${Array.from(
            OBSERVABILITY_KEYS
          )
            .map(() => '?')
            .join(',')})`
        )
        .all(userId, ...OBSERVABILITY_KEYS);
      const insertIfMissing = db.prepare(
        'INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)'
      );
      for (const row of legacyRows) {
        insertIfMissing.run(row.key, row.value, row.updated_at);
      }
    }

    for (const [key, val] of Object.entries(entries)) {
      const spec = SETTINGS_METADATA[key];
      if (!spec) continue;

      const targetTable = OBSERVABILITY_KEYS.has(key) ? 'system_settings' : table;

      // Handle resetting to default
      if (val === null) {
        if (targetTable === 'user_settings') {
          deleteUserKey.run(userId, key);
        } else {
          deleteSystemKey.run(key);
        }
        continue;
      }

      // Handle secrets: preserve existing if masked or blank
      if (spec.secret) {
        if (isMaskedSecret(val) || val === '') {
          continue;
        }
      }

      // Validate thresholds
      if (key === 'scorer_threshold') {
        const num = Number(val);
        if (isNaN(num) || num < 0 || num > 100) {
          throw new Error('scorer_threshold must be a number between 0 and 100');
        }
      }

      if (key === 'tailor_page_mode') {
        if (val !== 'single' && val !== 'multi') {
          throw new Error("tailor_page_mode must be 'single' or 'multi'");
        }
      }

      // Validate API base URL shape (scheme + embedded credentials).
      // SSRF IP-range enforcement happens at connection time.
      if (
        key === 'scorer_api_base' ||
        key === 'tailor_api_base' ||
        key === 'copilot_api_base' ||
        key === 'default_llm_api_base'
      ) {
        validateApiBase(val);
      }

      // Coerce & store as string
      const coerced = coerceValue(val, spec.type);
      if (targetTable === 'user_settings') {
        upsertUserSetting.run(userId, key, String(coerced), now);
      } else {
        upsertSystemSetting.run(key, String(coerced), now);
      }
    }
  });

  updateTx(newValues);
  return getAllSettings(db, { userId, isAdmin, maskSecrets: true });
}

/**
 * Resolves the instance-wide observability trace config from system_settings → env → defaults.
 * Falls back to the earliest user's user_settings if system_settings has no observability rows yet,
 * so previously saved admin UI keys work seamlessly without re-entry.
 */
export function getObservabilityTraceConfig(db, env = process.env) {
  let fallbackUserId = null;
  try {
    const firstUser = db.prepare('SELECT id FROM users ORDER BY created_at ASC LIMIT 1').get();
    if (firstUser?.id) fallbackUserId = firstUser.id;
  } catch {
    // Ignore if users table is unavailable
  }

  const { settings, meta } = getAllSettings(db, {
    userId: fallbackUserId,
    isAdmin: true,
    maskSecrets: false,
    env,
  });

  const opikEnabled = Boolean(
    settings.opik_enabled && (settings.opik_api_key || settings.opik_url_override)
  );
  const langfuseEnabled = Boolean(
    settings.langfuse_enabled && settings.langfuse_public_key && settings.langfuse_secret_key
  );
  const langsmithEnabled = Boolean(settings.langsmith_enabled && settings.langsmith_api_key);

  if (!opikEnabled && !langfuseEnabled && !langsmithEnabled) {
    const explicitlyConfigured =
      meta.opik_enabled?.source !== 'default' ||
      meta.langfuse_enabled?.source !== 'default' ||
      meta.langsmith_enabled?.source !== 'default';
    return explicitlyConfigured ? { disabled: true } : null;
  }

  return {
    ...(opikEnabled
      ? {
          opik: {
            enabled: true,
            api_key: settings.opik_api_key || null,
            project_name: settings.opik_project_name || 'jobfoundry',
            workspace: settings.opik_workspace || null,
            url_override: settings.opik_url_override || null,
          },
        }
      : {}),
    ...(langfuseEnabled
      ? {
          langfuse: {
            enabled: true,
            public_key: settings.langfuse_public_key,
            secret_key: settings.langfuse_secret_key,
            host: settings.langfuse_host || 'https://cloud.langfuse.com',
          },
        }
      : {}),
    ...(langsmithEnabled
      ? {
          langsmith: {
            enabled: true,
            api_key: settings.langsmith_api_key,
            project: settings.langsmith_project || 'jobfoundry',
            endpoint: settings.langsmith_endpoint || 'https://api.smith.langchain.com',
          },
        }
      : {}),
  };
}

export const DEFAULT_EXTENSION_CONFIG = {
  scanIntervalHours: 6,
  passiveMode: true,
  activeMode: false,
  activeModeDelayMs: 2000,
  maxPostingAgeDays: 30,
  titleFilter: {
    positive: [],
    negative: ['word:intern', 'junior', '.net', 'php', 'wordpress', 'embedded', 'firmware'],
  },
  locationFilter: {
    allow: [],
    block: [],
  },
  portals: {
    // Global Remote — ON by default (except ✦ paid-post boards)
    remoteok: false,
    weworkremotely: false,
    himalayas: true,
    arbeitnow: true,
    jobspresso: true,
    '4dayweek': true,
    remotive: true,
    workingnomads: true,
    hackernews: true,
    cryptocurrencyjobs: true,
    nodesk: true,
    larajobs: true,
    torre: true,
    themuse: true,
    landingjobs: true,
    flowxtra: true,
    thehub: true,
    'agentic-jobs': true,
    // Regional & Niche — ON by default
    jobicy: true,
    remotli: true,
    getonbrd: true,
    manfred: true,
    wttj: true,
    nofluffjobs: true,
    justjoin: true,
    solidjobs: true,
    senjob: true,
    jobbankca: true,
    arbeitsagentur: true,
    vdab: true,
    higheredjobs: true,
    glints: true,
    jobstreet: true,
    mycareersfuture: true,
    careerviet: true,
    itviec: true,
    yourator: true,
    // Company-Specific — ON by default
    ibm: true,
    amazon: true,
    'a16z-speedrun-talent': true,
  },
  trackedCompanies: [],
  searchBoards: {
    linkedin: true,
    indeed: true,
    glassdoor: true,
    hiringcafe: true,
    adzuna: false,
    ziprecruiter: false,
    google: false,
    naukri: false,
  },
  searchMaxResultsPerTerm: 25,
  adzunaAppId: null,
  adzunaAppKey: null,
  adzunaCountry: 'us',
};

/**
 * Validates a partial or complete extension configuration payload.
 */
export function validateExtensionConfig(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Extension configuration must be an object');
  }

  if (patch.scanIntervalHours !== undefined) {
    if (
      typeof patch.scanIntervalHours !== 'number' ||
      !Number.isFinite(patch.scanIntervalHours) ||
      patch.scanIntervalHours < 1
    ) {
      throw new Error('scanIntervalHours must be a number >= 1');
    }
  }

  if (patch.maxPostingAgeDays !== undefined) {
    if (
      typeof patch.maxPostingAgeDays !== 'number' ||
      !Number.isFinite(patch.maxPostingAgeDays) ||
      patch.maxPostingAgeDays < 0
    ) {
      throw new Error('maxPostingAgeDays must be a non-negative number');
    }
  }

  if (patch.activeModeDelayMs !== undefined) {
    if (
      typeof patch.activeModeDelayMs !== 'number' ||
      !Number.isFinite(patch.activeModeDelayMs) ||
      patch.activeModeDelayMs < 0
    ) {
      throw new Error('activeModeDelayMs must be a non-negative number');
    }
  }

  if (patch.passiveMode !== undefined && typeof patch.passiveMode !== 'boolean') {
    throw new Error('passiveMode must be a boolean');
  }

  if (patch.activeMode !== undefined && typeof patch.activeMode !== 'boolean') {
    throw new Error('activeMode must be a boolean');
  }

  if (patch.titleFilter !== undefined) {
    if (
      !patch.titleFilter ||
      typeof patch.titleFilter !== 'object' ||
      Array.isArray(patch.titleFilter)
    ) {
      throw new Error('titleFilter must be an object with positive and negative arrays');
    }
    if (patch.titleFilter.positive !== undefined && !Array.isArray(patch.titleFilter.positive)) {
      throw new Error('titleFilter.positive must be an array of strings');
    }
    if (patch.titleFilter.negative !== undefined && !Array.isArray(patch.titleFilter.negative)) {
      throw new Error('titleFilter.negative must be an array of strings');
    }
  }

  if (patch.locationFilter !== undefined) {
    if (
      !patch.locationFilter ||
      typeof patch.locationFilter !== 'object' ||
      Array.isArray(patch.locationFilter)
    ) {
      throw new Error('locationFilter must be an object with allow and block arrays');
    }
    if (patch.locationFilter.allow !== undefined && !Array.isArray(patch.locationFilter.allow)) {
      throw new Error('locationFilter.allow must be an array of strings');
    }
    if (patch.locationFilter.block !== undefined && !Array.isArray(patch.locationFilter.block)) {
      throw new Error('locationFilter.block must be an array of strings');
    }
  }

  if (patch.portals !== undefined) {
    if (!patch.portals || typeof patch.portals !== 'object' || Array.isArray(patch.portals)) {
      throw new Error('portals must be a key-value object of portal identifiers');
    }
  }

  if (patch.trackedCompanies !== undefined && !Array.isArray(patch.trackedCompanies)) {
    throw new Error('trackedCompanies must be an array');
  }

  if (patch.searchBoards !== undefined) {
    if (
      !patch.searchBoards ||
      typeof patch.searchBoards !== 'object' ||
      Array.isArray(patch.searchBoards)
    ) {
      throw new Error('searchBoards must be a key-value object of board identifiers');
    }
    for (const [key, value] of Object.entries(patch.searchBoards)) {
      if (!Object.hasOwn(DEFAULT_EXTENSION_CONFIG.searchBoards, key)) {
        throw new Error(`searchBoards contains unknown board: ${key}`);
      }
      if (typeof value !== 'boolean') {
        throw new Error(`searchBoards["${key}"] must be a boolean`);
      }
    }
  }

  if (patch.searchMaxResultsPerTerm !== undefined) {
    if (
      typeof patch.searchMaxResultsPerTerm !== 'number' ||
      !Number.isInteger(patch.searchMaxResultsPerTerm) ||
      patch.searchMaxResultsPerTerm < 1 ||
      patch.searchMaxResultsPerTerm > 200
    ) {
      throw new Error('searchMaxResultsPerTerm must be an integer between 1 and 200');
    }
  }

  if (
    patch.adzunaAppId !== undefined &&
    patch.adzunaAppId !== null &&
    typeof patch.adzunaAppId !== 'string'
  ) {
    throw new Error('adzunaAppId must be a string or null');
  }

  if (
    patch.adzunaAppKey !== undefined &&
    patch.adzunaAppKey !== null &&
    typeof patch.adzunaAppKey !== 'string'
  ) {
    throw new Error('adzunaAppKey must be a string or null');
  }

  if (
    patch.adzunaCountry !== undefined &&
    patch.adzunaCountry !== null &&
    typeof patch.adzunaCountry !== 'string'
  ) {
    throw new Error('adzunaCountry must be a string or null');
  }
}

/**
 * Returns the effective extension configuration for a user, falling back to system defaults.
 */
export function getExtensionConfig(db, userId = null) {
  const registered = isRegisteredUser(db, userId);

  let raw = null;
  let userRowFound = false;
  if (registered) {
    try {
      const row = db
        .prepare("SELECT value FROM user_settings WHERE user_id = ? AND key = 'extension_config'")
        .get(userId);
      if (row?.value) {
        raw = row.value;
        userRowFound = true;
      }
    } catch {
      // user_settings table missing or query error
    }
  }

  if (!raw) {
    try {
      const row = db
        .prepare("SELECT value FROM system_settings WHERE key = 'extension_config'")
        .get();
      if (row?.value) raw = row.value;
    } catch {
      // system_settings table missing or query error
    }
  }

  let stored = {};
  if (raw) {
    try {
      stored = JSON.parse(raw);
    } catch {
      stored = {};
    }
  }

  return {
    ...DEFAULT_EXTENSION_CONFIG,
    ...stored,
    titleFilter: {
      ...DEFAULT_EXTENSION_CONFIG.titleFilter,
      ...(stored.titleFilter || {}),
    },
    locationFilter: {
      ...DEFAULT_EXTENSION_CONFIG.locationFilter,
      ...(stored.locationFilter || {}),
    },
    portals: {
      ...DEFAULT_EXTENSION_CONFIG.portals,
      ...(stored.portals || {}),
    },
    trackedCompanies: stored.trackedCompanies || DEFAULT_EXTENSION_CONFIG.trackedCompanies,
    searchBoards: {
      ...DEFAULT_EXTENSION_CONFIG.searchBoards,
      ...(stored.searchBoards || {}),
    },
    searchMaxResultsPerTerm:
      stored.searchMaxResultsPerTerm ?? DEFAULT_EXTENSION_CONFIG.searchMaxResultsPerTerm,
    // Never inherit operator-level Adzuna secrets via the system fallback:
    // registered users without their own row start from safe defaults.
    adzunaAppId:
      registered && !userRowFound
        ? DEFAULT_EXTENSION_CONFIG.adzunaAppId
        : (stored.adzunaAppId ?? DEFAULT_EXTENSION_CONFIG.adzunaAppId),
    adzunaAppKey:
      registered && !userRowFound
        ? DEFAULT_EXTENSION_CONFIG.adzunaAppKey
        : (stored.adzunaAppKey ?? DEFAULT_EXTENSION_CONFIG.adzunaAppKey),
    adzunaCountry: stored.adzunaCountry ?? DEFAULT_EXTENSION_CONFIG.adzunaCountry,
  };
}

/**
 * Updates extension configuration in SQLite.
 * Scoped to user_settings for registered users, system_settings for operators/devs.
 */
export function updateExtensionConfig(db, userId, patch = {}) {
  validateExtensionConfig(patch);

  const current = getExtensionConfig(db, userId);
  const next = {
    titleFilter: patch.titleFilter
      ? {
          positive: patch.titleFilter.positive ?? current.titleFilter.positive,
          negative: patch.titleFilter.negative ?? current.titleFilter.negative,
        }
      : current.titleFilter,
    maxPostingAgeDays:
      patch.maxPostingAgeDays !== undefined
        ? Number(patch.maxPostingAgeDays)
        : current.maxPostingAgeDays,
    locationFilter: patch.locationFilter
      ? {
          allow: patch.locationFilter.allow ?? current.locationFilter.allow,
          block: patch.locationFilter.block ?? current.locationFilter.block,
        }
      : current.locationFilter,
    portals: patch.portals ? { ...current.portals, ...patch.portals } : current.portals,
    passiveMode: patch.passiveMode ?? current.passiveMode,
    activeMode: patch.activeMode ?? current.activeMode,
    activeModeDelayMs:
      patch.activeModeDelayMs !== undefined
        ? Number(patch.activeModeDelayMs)
        : current.activeModeDelayMs,
    scanIntervalHours:
      patch.scanIntervalHours !== undefined
        ? Number(patch.scanIntervalHours)
        : current.scanIntervalHours,
    trackedCompanies: patch.trackedCompanies ?? current.trackedCompanies,
    searchBoards: patch.searchBoards
      ? { ...current.searchBoards, ...patch.searchBoards }
      : current.searchBoards,
    searchMaxResultsPerTerm:
      patch.searchMaxResultsPerTerm !== undefined
        ? Number(patch.searchMaxResultsPerTerm)
        : current.searchMaxResultsPerTerm,
    adzunaAppId: patch.adzunaAppId !== undefined ? patch.adzunaAppId : current.adzunaAppId,
    adzunaAppKey: patch.adzunaAppKey !== undefined ? patch.adzunaAppKey : current.adzunaAppKey,
    adzunaCountry: patch.adzunaCountry !== undefined ? patch.adzunaCountry : current.adzunaCountry,
  };

  const now = Date.now();
  const table = isRegisteredUser(db, userId) ? 'user_settings' : 'system_settings';

  if (table === 'user_settings') {
    db.prepare(
      `
      INSERT INTO user_settings (user_id, key, value, updated_at)
      VALUES (?, 'extension_config', ?, ?)
      ON CONFLICT(user_id, key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `
    ).run(userId, JSON.stringify(next), now);
  } else {
    db.prepare(
      `
      INSERT INTO system_settings (key, value, updated_at)
      VALUES ('extension_config', ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `
    ).run(JSON.stringify(next), now);
  }

  return next;
}
