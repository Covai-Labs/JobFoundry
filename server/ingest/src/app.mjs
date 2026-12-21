import { registerSpray } from './jobs/spray.mjs';
import Fastify from 'fastify';
import { Agent, setGlobalDispatcher } from 'undici';
import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  statSync,
  createReadStream,
} from 'node:fs';
import { resolve, relative, isAbsolute, extname, sep } from 'node:path';

// Configure global undici dispatcher with 30-minute timeout for multi-stage LLM calls
try {
  setGlobalDispatcher(
    new Agent({
      headersTimeout: 1_800_000,
      bodyTimeout: 1_800_000,
      connectTimeout: 60_000,
    })
  );
} catch {}

import { randomUUID } from 'node:crypto';
import { screeningAnswer, screeningFacts, screeningPayload } from './jobs/screening.mjs';
import {
  confirmApplicationSubmission,
  getApplicationSubmission,
  updateApplicationSubmission,
} from './jobs/applications.mjs';
import { normalizeJob } from './jobs/normalize.mjs';
import { fingerprintFor, insertIfNew } from './jobs/dedup.mjs';
import { analyzeRepost, normalizeCompany } from './jobs/detect-reposts.mjs';
import { parseJobDescription } from './jobs/parse-jd.mjs';
import { searchEmployers } from './jobs/employers-registry.mjs';
import { parseResumeText } from './resume/parse-resume.mjs';
import { suggestRolesFromResume } from './resume/suggest-roles.mjs';
import { renderResumeMarkdown } from './resumes/resume-markdown.mjs';
import { cleanBoilerplate } from './jobs/decant.mjs';
import {
  enqueueTask,
  leaseNextTask,
  fulfillTask,
  getTaskStatus,
  getRelayStatus,
} from './relay/task-queue.mjs';
import { hashPassword, verifyPassword } from './auth/passwords.mjs';
import { createToken, verifyToken, generateApiKey } from './auth/tokens.mjs';
import {
  getUserResumes,
  getActiveResume,
  saveUserResume,
  updateUserResume,
  setActiveResume,
  deleteUserResume,
  validateResumeJson,
} from './resumes/resumes.mjs';
import { getUserFacts, createUserFact, updateUserFact, deleteUserFact } from './facts/facts.mjs';
import {
  listConnections,
  getConnection,
  createConnection,
  updateConnection,
  deleteConnection,
} from './settings/connections-store.mjs';
import {
  defaultBaseForProvider,
  inferProviderFromModel,
  normalizeApiBase,
  resolveFeatureLlmConfig,
} from './settings/llm-resolve.mjs';
import {
  DEFAULT_EXTENSION_CONFIG,
  DEFAULT_PROMPT_TEMPLATES,
  getAllSettings,
  getEffectiveSetting,
  getEffectiveSettingWithSource,
  getExtensionConfig,
  getObservabilityTraceConfig,
  isRegisteredUser,
  updateExtensionConfig,
  updateSettings,
} from './settings/settings.mjs';
import { safeFetch } from './security/ssrf.mjs';
import {
  buildExportArchive,
  ExportBusyError,
  ExportLimitError,
  getExportJobs,
  getMasterResume,
  getTailoredJobs,
  getTailoredResume,
  jobsToCsv,
} from './export/export.mjs';

function bearerToken(header) {
  if (typeof header !== 'string') return '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

// ---------------------------------------------------------------------------
// Funnel stage ordering — used to track the furthest pipeline stage reached.
// Only forward-progression statuses advance furthest_stage; terminal states
// (rejected, archived, error variants) never move it backwards.
// ---------------------------------------------------------------------------
const STAGE_RANK = { captured: 0, tailored: 1, applied: 2, interview: 3, offer: 4 };

/** Map a job status value to its funnel stage name, or null for non-stage statuses. */
function statusToStage(status) {
  switch (status) {
    case 'new':
    case 'saved':
    case 'rejected_by_score':
    case 'invalid_job':
    case 'score_failed':
      return 'captured';
    case 'tailored':
    case 'tailor_failed':
      return 'tailored';
    case 'applied':
      return 'applied';
    case 'interview':
      return 'interview';
    case 'offer':
      return 'offer';
    default:
      return null;
  }
}

/**
 * Returns the furthest_stage value to persist when transitioning to `newStatus`.
 * Only advances; never retreats (e.g. un-applying keeps furthest_stage = 'applied').
 *
 * @param {string|null} current - Current furthest_stage value from the DB row.
 * @param {string} newStatus    - Incoming job status being written.
 * @returns {string|null}       - New furthest_stage to store, or null to leave unchanged.
 */
function advanceFurthestStage(current, newStatus) {
  const newStage = statusToStage(newStatus);
  if (!newStage) return current ?? null; // terminal status — keep what we have
  const currentRank = current != null ? (STAGE_RANK[current] ?? -1) : -1;
  const newRank = STAGE_RANK[newStage] ?? -1;
  return newRank > currentRank ? newStage : (current ?? null);
}

/**
 * Build the JobFoundry ingest API application.
 *
 * @param {object} options - Application dependencies and runtime options.
 * @returns {import('fastify').FastifyInstance} The configured Fastify application.
 */
export function buildApp({
  db,
  apiKeys = [],
  jwtSecret = 'jobfoundry-default-jwt-secret',
  artifactsDir = './data/artifacts',
  serverUrl = '',
  staticDir = null,
  logger = process.env.NODE_ENV === 'test' ? false : true,
}) {
  const legacyKeys = new Set(apiKeys ?? []);
  const app = Fastify({
    logger,
    bodyLimit: 10 * 1024 * 1024, // 10 MiB to accommodate large job-board ingest batches
    requestIdHeader: 'x-request-id',
    genReqId: (req) =>
      req.headers['x-request-id'] || `req_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    trustProxy: (() => {
      const value = String(process.env.TRUST_PROXY || '').trim();
      if (!value) return false;
      if (value === 'true' || value === '1') return true;
      if (value === 'false' || value === '0') return false;
      return value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    })(),
  });

  // Handle empty JSON bodies gracefully across DELETE, PUT, POST
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    if (!body || body.length === 0) {
      done(null, {});
      return;
    }
    try {
      const json = JSON.parse(body);
      done(null, json);
    } catch (err) {
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  // Enable CORS & propagate Request ID
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Request-ID');
    reply.header('x-request-id', request.id);
    if (request.method === 'OPTIONS') {
      return reply.code(200).send();
    }
  });

  // Resolve user from Authorization header
  function resolveUser(request) {
    const token = bearerToken(request.headers.authorization);
    if (!token) return null;

    // 1. Check if token is a user API key
    const userByKey = db
      .prepare('SELECT id, email, name, api_key, is_admin FROM users WHERE api_key = ?')
      .get(token);
    if (userByKey) {
      return {
        id: userByKey.id,
        email: userByKey.email,
        name: userByKey.name,
        apiKey: userByKey.api_key,
        isAdmin: Boolean(userByKey.is_admin),
      };
    }

    // 2. Check if token is a JWT
    const payload = verifyToken(token, jwtSecret);
    if (payload && payload.userId) {
      const userById = db
        .prepare('SELECT id, email, name, api_key, is_admin FROM users WHERE id = ?')
        .get(payload.userId);
      if (userById) {
        return {
          id: userById.id,
          email: userById.email,
          name: userById.name,
          apiKey: userById.api_key,
          isAdmin: Boolean(userById.is_admin),
        };
      }
    }

    // 3. Fallback: check legacy pre-shared API keys
    if (legacyKeys.has(token)) {
      return {
        id: 'legacy-admin',
        email: 'admin@jobfoundry.local',
        name: 'Admin',
        apiKey: token,
        isAdmin: true,
      };
    }

    return null;
  }

  function authenticate(request, reply) {
    // If no static keys and no users exist yet, allow open dev access
    const userCount = db.prepare('SELECT COUNT(*) as n FROM users').get().n;
    if (legacyKeys.size === 0 && userCount === 0) {
      request.user = {
        id: 'dev-user',
        email: 'dev@jobfoundry.local',
        name: 'Developer',
        apiKey: '',
        isAdmin: false,
      };
      return true;
    }

    const user = resolveUser(request);
    if (!user) {
      reply.code(401).send({ error: 'unauthorized' });
      return false;
    }
    request.user = user;
    return true;
  }

  function canAccessJob(userId, jobId) {
    if (!isRegisteredUser(db, userId)) return true;
    return Boolean(
      db.prepare('SELECT 1 FROM user_jobs WHERE user_id = ? AND job_id = ?').get(userId, jobId)
    );
  }

  function getRegistrationStatus() {
    const envMode = String(process.env.REGISTRATION_MODE || 'open')
      .trim()
      .toLowerCase();
    const environmentLocked = envMode === 'disabled';
    const setting = db
      .prepare("SELECT value FROM system_settings WHERE key = 'registration_open'")
      .get();
    const registrationOpen = setting ? setting.value !== 'false' : true;
    const userCount = db.prepare('SELECT COUNT(*) as n FROM users').get().n;
    return { open: !environmentLocked && registrationOpen, environmentLocked, userCount };
  }

  function requireAdmin(request, reply) {
    if (!authenticate(request, reply)) return false;
    if (!request.user.isAdmin) {
      reply.code(403).send({ error: 'administrator access required' });
      return false;
    }
    return true;
  }

  // Health check
  app.get('/health', async () => ({ ok: true }));

  // GET /api/v1/diagnostics - Health & system telemetry
  // Rate limited via checkRateLimit() below. CodeQL's
  // js/missing-rate-limiting query only recognises third-party limiter
  // middleware, so its alert for this route is dismissed as a false positive.
  app.get('/api/v1/diagnostics', async (request, reply) => {
    if (!checkRateLimit(request, reply, 30)) return;
    if (!requireAdmin(request, reply)) return;

    const jobStats = db
      .prepare(
        `SELECT 
          COUNT(*) as total_jobs,
          SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) as new_jobs,
          SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END) as applied_jobs,
          SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected_jobs,
          SUM(CASE WHEN fit_score IS NULL THEN 1 ELSE 0 END) as unscored_jobs
        FROM jobs`
      )
      .get();

    const userCount = db.prepare('SELECT COUNT(*) as n FROM users').get().n;
    const resumeCount = db.prepare('SELECT COUNT(*) as n FROM user_resumes').get().n;

    return {
      status: 'healthy',
      uptime: process.uptime(),
      timestamp: Date.now(),
      version: '0.1.0',
      database: {
        totalJobs: jobStats?.total_jobs || 0,
        unscoredJobs: jobStats?.unscored_jobs || 0,
        newJobs: jobStats?.new_jobs || 0,
        appliedJobs: jobStats?.applied_jobs || 0,
        rejectedJobs: jobStats?.rejected_jobs || 0,
        totalUsers: userCount || 0,
        totalResumes: resumeCount || 0,
      },
      environment: {
        nodeVersion: process.version,
        platform: process.platform,
      },
    };
  });

  // GET /api/v1/employers/search - Search vendored career-ops employer ATS boards
  app.get('/api/v1/employers/search', async (request) => {
    const { q = '', ats = '', limit = '25' } = request.query || {};
    return searchEmployers({
      q: String(q || ''),
      ats: String(ats || ''),
      limit: Number(limit) || 25,
    });
  });

  // GET /api/v1/extension/config - Seed & runtime config bundle for browser extension
  app.get('/api/v1/extension/config', async (request) => {
    const hostHeader = request.headers.host;
    const protocol = request.headers['x-forwarded-proto'] || request.protocol || 'http';
    const computedUrl =
      serverUrl || (hostHeader ? `${protocol}://${hostHeader}` : 'http://localhost:8080');

    const user = resolveUser(request);
    const threshold = user
      ? (getEffectiveSetting(db, 'scorer_threshold', process.env, user?.id) ?? 75)
      : 75;
    const extConfig = user ? getExtensionConfig(db, user?.id) : { ...DEFAULT_EXTENSION_CONFIG };

    return {
      serverUrl: computedUrl,
      apiKey: user?.apiKey || null,
      userEmail: user?.email || null,
      fitThreshold: threshold,
      ...extConfig,
    };
  });

  // Rate limiter store and helper to mitigate abuse and satisfy security auditing
  const rateLimitStore = new Map();
  let lastRateLimitSweep = Date.now();
  /**
   * Enforce a process-local sliding-window request limit for a client address.
   *
   * @param {import('fastify').FastifyRequest} request - The incoming request.
   * @param {import('fastify').FastifyReply} reply - The response used for limit errors.
   * @param {number} max - Maximum requests allowed during the window.
   * @param {number} windowMs - Sliding-window duration in milliseconds.
   * @returns {boolean} Whether the request may continue.
   */
  function checkRateLimit(request, reply, max = 60, windowMs = 60000) {
    const ip = request.ip || request.headers['x-forwarded-for'] || '127.0.0.1';
    const route = request.routeOptions?.url || request.url.split('?')[0];
    const bucketKey = `${route}:${ip}`;
    const now = Date.now();
    const windowStart = now - windowMs;
    if (now - lastRateLimitSweep > windowMs) {
      for (const [key, timestamps] of rateLimitStore) {
        if (!timestamps.some((ts) => ts > windowStart)) rateLimitStore.delete(key);
      }
      lastRateLimitSweep = now;
    }
    const timestamps = (rateLimitStore.get(bucketKey) || []).filter((ts) => ts > windowStart);
    if (timestamps.length >= max) {
      reply.code(429).send({ error: 'Too many requests, please try again later.' });
      return false;
    }
    timestamps.push(now);
    rateLimitStore.set(bucketKey, timestamps);
    return true;
  }

  // PUT /api/v1/extension/config - Update extension configuration (per-user or operator)
  app.put(
    '/api/v1/extension/config',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;
      const body = request.body || {};
      try {
        const updated = updateExtensionConfig(db, request.user.id, body);
        const hostHeader = request.headers.host;
        const protocol = request.headers['x-forwarded-proto'] || request.protocol || 'http';
        const computedUrl =
          serverUrl || (hostHeader ? `${protocol}://${hostHeader}` : 'http://localhost:8080');
        const threshold =
          getEffectiveSetting(db, 'scorer_threshold', process.env, request.user.id) ?? 75;
        return {
          ok: true,
          config: {
            serverUrl: computedUrl,
            apiKey: request.user.apiKey,
            userEmail: request.user.email,
            fitThreshold: threshold,
            ...updated,
          },
        };
      } catch (err) {
        return reply.code(400).send({ error: err.message });
      }
    }
  );

  // POST /api/v1/extension/search-runs - Record an extension discovery/search/scan run (keeps last 100 runs; full response for last 7)
  app.post('/api/v1/extension/search-runs', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const toCount = (v) =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    const toStringArray = (v, maxItems = 50, maxItemLen = 200, maxTotalChars = 16384) => {
      if (!Array.isArray(v)) return [];
      const out = [];
      let totalChars = 0;
      for (const item of v) {
        if (out.length >= maxItems) break;
        if (typeof item !== 'string') continue;
        const trimmed = item.trim().slice(0, maxItemLen);
        if (!trimmed) continue;
        if (totalChars + trimmed.length > maxTotalChars) break;
        out.push(trimmed);
        totalChars += trimmed.length;
      }
      return out;
    };
    const runType =
      body.runType === 'discover' || body.runType === 'scan' || body.runType === 'search'
        ? body.runType
        : 'search';
    const triggerSource =
      body.triggerSource === 'scheduled' || body.triggerSource === 'shortcut'
        ? body.triggerSource
        : 'manual';
    const durationMs = toCount(body.durationMs);
    const sampleDropped = Array.isArray(body.sampleDropped)
      ? body.sampleDropped
          .filter((item) => item && typeof item === 'object')
          .slice(0, 50)
          .map((item) => ({
            title: typeof item.title === 'string' ? item.title.slice(0, 200) : '',
            company: typeof item.company === 'string' ? item.company.slice(0, 120) : '',
            location: typeof item.location === 'string' ? item.location.slice(0, 120) : '',
            source: typeof item.source === 'string' ? item.source.slice(0, 60) : '',
            url: typeof item.url === 'string' ? item.url.slice(0, 500) : '',
            dropReason:
              typeof item.dropReason === 'string' ? item.dropReason.slice(0, 60) : 'filtered',
          }))
      : [];

    let responseJson = null;
    if (body.responsePayload !== undefined && body.responsePayload !== null) {
      try {
        const serialized = JSON.stringify(body.responsePayload);
        if (serialized.length <= 262144) {
          responseJson = serialized;
        } else {
          responseJson = JSON.stringify({
            truncated: true,
            byteLength: serialized.length,
            preview: serialized.slice(0, 8192),
          });
        }
      } catch {
        responseJson = null;
      }
    }

    const id = `srun_${randomUUID()}`;
    const createdAt = Date.now();
    const userId = request.user.id;

    db.transaction(() => {
      db.prepare(
        `INSERT INTO search_runs (
          id, user_id, created_at, run_type, trigger_source, duration_ms,
          terms_json, boards_json, portals_json,
          total_found, after_location, after_normalize, after_dedup,
          server_ingested, server_deduped, errors_json, sample_dropped_json, response_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        userId,
        createdAt,
        runType,
        triggerSource,
        durationMs,
        JSON.stringify(toStringArray(body.termsSearched, 50)),
        JSON.stringify(toStringArray(body.boardsSearched, 20)),
        JSON.stringify(toStringArray(body.portalsSearched, 100)),
        toCount(body.totalFound),
        toCount(body.afterLocationFilter),
        toCount(body.afterNormalize),
        toCount(body.afterExtensionDedup),
        toCount(body.serverIngested),
        toCount(body.serverDeduped),
        JSON.stringify(toStringArray(body.errors, 50)),
        JSON.stringify(sampleDropped),
        responseJson
      );

      db.prepare(
        `UPDATE search_runs
         SET response_json = NULL
         WHERE user_id = ?
           AND response_json IS NOT NULL
           AND id NOT IN (
             SELECT id FROM search_runs
             WHERE user_id = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT 7
           )`
      ).run(userId, userId);

      db.prepare(
        `DELETE FROM search_runs
         WHERE user_id = ?
           AND id NOT IN (
             SELECT id FROM search_runs
             WHERE user_id = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT 100
           )`
      ).run(userId, userId);
    })();

    return reply.code(201).send({ ok: true, id, createdAt });
  });

  // GET /api/v1/extension/search-runs - Retrieve up to last 100 extension runs for the user
  app.get('/api/v1/extension/search-runs', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const rawLimit = Number(request.query?.limit);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 100;
    const rows = db
      .prepare(
        `SELECT id, created_at, run_type, trigger_source, duration_ms,
                terms_json, boards_json, portals_json,
                total_found, after_location, after_normalize, after_dedup,
                server_ingested, server_deduped, errors_json, sample_dropped_json, response_json
         FROM search_runs
         WHERE user_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(request.user.id, limit);

    const safeParse = (raw, fallback = []) => {
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : fallback;
      } catch {
        return fallback;
      }
    };

    const safeParseObject = (raw) => {
      if (!raw || typeof raw !== 'string') return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };

    return {
      runs: rows.map((r) => ({
        id: r.id,
        createdAt: r.created_at,
        runType: r.run_type || 'search',
        triggerSource: r.trigger_source || 'manual',
        durationMs: r.duration_ms ?? 0,
        termsSearched: safeParse(r.terms_json),
        boardsSearched: safeParse(r.boards_json),
        portalsSearched: safeParse(r.portals_json),
        totalFound: r.total_found,
        afterLocationFilter: r.after_location,
        afterNormalize: r.after_normalize,
        afterExtensionDedup: r.after_dedup,
        serverIngested: r.server_ingested,
        serverDeduped: r.server_deduped,
        errors: safeParse(r.errors_json),
        sampleDropped: safeParse(r.sample_dropped_json),
        responsePayload: safeParseObject(r.response_json),
      })),
    };
  });

  // --- SYSTEM SETTINGS ROUTES ---

  // GET /api/v1/settings - Get effective settings with masked secrets
  app.get(
    '/api/v1/settings',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;
      return getAllSettings(db, {
        userId: request.user.id,
        isAdmin: Boolean(request.user.isAdmin),
        maskSecrets: true,
      });
    }
  );

  // PUT /api/v1/settings - Update settings (per-user for registered users, system-level for operators)
  app.put(
    '/api/v1/settings',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;
      const body = request.body || {};
      try {
        const updated = updateSettings(db, body, request.user.id, {
          isAdmin: Boolean(request.user.isAdmin),
        });
        return { ok: true, ...updated };
      } catch (err) {
        const status = err.message?.includes('administrator access required') ? 403 : 400;
        return reply.code(status).send({ error: err.message });
      }
    }
  );

  // --- NAMED CONNECTIONS ROUTES ---

  // GET /api/v1/settings/connections - List all connections with masked secrets
  app.get(
    '/api/v1/settings/connections',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;
      const connections = listConnections(db, { userId: request.user.id });
      return { ok: true, connections };
    }
  );

  // POST /api/v1/settings/connections - Create a custom connection
  app.post(
    '/api/v1/settings/connections',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;
      try {
        const connection = createConnection(db, request.body || {}, { userId: request.user.id });
        return reply.code(201).send({ ok: true, connection });
      } catch (err) {
        return reply.code(400).send({ ok: false, error: err.message });
      }
    }
  );

  // PUT /api/v1/settings/connections/:id - Update connection (built-in base URLs cannot be changed)
  app.put(
    '/api/v1/settings/connections/:id',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;
      try {
        const connection = updateConnection(db, request.params.id, request.body || {}, {
          userId: request.user.id,
        });
        return { ok: true, connection };
      } catch (err) {
        return reply.code(400).send({ ok: false, error: err.message });
      }
    }
  );

  // DELETE /api/v1/settings/connections/:id - Delete custom connection
  app.delete(
    '/api/v1/settings/connections/:id',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;
      try {
        const result = deleteConnection(db, request.params.id, { userId: request.user.id });
        return { ok: true, ...result };
      } catch (err) {
        return reply.code(400).send({ ok: false, error: err.message });
      }
    }
  );

  // POST /api/v1/settings/connections/:id/test - Test a specific connection
  app.post(
    '/api/v1/settings/connections/:id/test',
    {
      config: {
        rateLimit: {
          max: 15,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 15,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 15)) return;
      if (!authenticate(request, reply)) return;
      const connectionId = request.params.id;
      const conn = getConnection(db, connectionId, {
        userId: request.user.id,
        includeSecret: true,
      });
      if (!conn) {
        return reply.code(404).send({ ok: false, error: `Connection not found: ${connectionId}` });
      }

      const body = request.body || {};
      const hasDraftKey = Boolean(body.apiKey && !body.apiKey.includes('••••'));
      const effectiveKey = hasDraftKey ? body.apiKey.trim() : conn.apiKey;

      if (!effectiveKey && conn.apiType !== 'ollama') {
        return reply.code(400).send({
          ok: false,
          endpoint: conn.baseUrl,
          error: 'No API key configured for this connection. Please enter an API key to test.',
        });
      }

      const startTime = Date.now();
      const testModel =
        body.model ||
        (conn.apiType === 'openrouter' ? 'openrouter/openrouter/free' : 'gpt-4o-mini');

      // Attempt through tailor service first
      const tailorPort = process.env.TAILOR_PORT || 8081;
      const resumeOpsUrl = `http://127.0.0.1:${tailorPort}`;
      try {
        const tailorResp = await safeFetch(`${resumeOpsUrl.replace(/\/$/, '')}/api/v1/test-llm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(10000),
          redirect: 'error',
          body: JSON.stringify({
            model: testModel,
            api_key: effectiveKey,
            api_base: conn.baseUrl,
          }),
        });
        if (tailorResp.ok) {
          const data = await tailorResp.json();
          if (data.success) {
            return {
              ok: true,
              success: true,
              connectionId,
              endpoint: conn.baseUrl,
              latencyMs: data.latencyMs || Date.now() - startTime,
              message:
                data.message ||
                `Connected successfully (${data.latencyMs || Date.now() - startTime}ms)`,
            };
          }
          return reply.code(400).send({
            ok: false,
            success: false,
            connectionId,
            endpoint: conn.baseUrl,
            latencyMs: data.latencyMs || Date.now() - startTime,
            error: data.error || 'Connection failed',
          });
        }
      } catch (err) {
        if (err.name === 'TimeoutError' || err.name === 'AbortError') {
          return reply.code(504).send({
            ok: false,
            endpoint: conn.baseUrl,
            error: 'Connection test timed out after 10 seconds',
          });
        }
      }

      // Direct fallback
      try {
        const directBase = conn.baseUrl.replace(/\/$/, '');
        let directModel = testModel;
        if (directBase === 'https://openrouter.ai/api/v1') {
          if (testModel === 'openrouter/openrouter/free') directModel = 'openrouter/free';
          else if (testModel === 'openrouter/openrouter/auto') directModel = 'openrouter/auto';
        }

        const directHeaders = {
          'Content-Type': 'application/json',
        };
        if (effectiveKey) {
          directHeaders['Authorization'] = `Bearer ${effectiveKey}`;
        }

        // nosemgrep: codacy.yaml.security.hard-coded-tokens
        // nosemgrep: hard-coded-tokens
        const resp = await safeFetch(`${directBase}/chat/completions`, {
          method: 'POST',
          headers: directHeaders,
          signal: AbortSignal.timeout(12000),
          redirect: 'error',
          body: JSON.stringify({
            model: directModel,
            messages: [{ role: 'user', content: 'Reply with the word OK.' }],
          }),
        });

        const latencyMs = Date.now() - startTime;
        if (resp.ok) {
          return {
            ok: true,
            success: true,
            connectionId,
            endpoint: conn.baseUrl,
            latencyMs,
            message: `Connected successfully (${latencyMs}ms)`,
          };
        }
        let errBody = '';
        try {
          const errData = await resp.json();
          errBody = errData?.error?.message || errData?.message || JSON.stringify(errData);
        } catch {
          errBody = await resp.text().catch(() => '');
        }
        return reply.code(400).send({
          ok: false,
          success: false,
          connectionId,
          endpoint: conn.baseUrl,
          latencyMs,
          error: `HTTP ${resp.status}: ${errBody || 'Connection failed'}`,
        });
      } catch (directErr) {
        const latencyMs = Date.now() - startTime;
        return reply.code(400).send({
          ok: false,
          success: false,
          connectionId,
          endpoint: conn.baseUrl,
          latencyMs,
          error: directErr.message || 'Connection failed',
        });
      }
    }
  );

  // GET /api/v1/settings/prompt-templates/defaults - Factory default prompt templates
  app.get(
    '/api/v1/settings/prompt-templates/defaults',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;
      return { ok: true, defaults: DEFAULT_PROMPT_TEMPLATES };
    }
  );

  // POST /api/v1/settings/test-llm - Live test connection against LLM endpoint
  app.post(
    '/api/v1/settings/test-llm',
    {
      config: {
        rateLimit: {
          max: 15,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 15,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 15)) return;
      if (!authenticate(request, reply)) return;
      const userId = request.user.id;
      const registered = isRegisteredUser(db, userId);
      const {
        connectionId,
        provider,
        model,
        apiKey,
        apiBase,
        feature: rawFeature = 'gateway',
      } = request.body || {};
      const ALLOWED_FEATURES = new Set(['gateway', 'scorer', 'tailor', 'copilot']);
      if (!ALLOWED_FEATURES.has(rawFeature)) {
        return reply.code(400).send({ success: false, error: 'invalid feature' });
      }
      const feature = rawFeature;

      // Per-user effective settings (BYOK): a registered user may only test with
      // their own key — the platform/shared key is never used as a fallback.
      // Credentials resolve as one unit so a feature's key is never paired with
      // another credential scope's base URL (the 401 token_not_found_in_db bug).
      const resolved = resolveFeatureLlmConfig(db, feature, { userId });

      let targetConn = null;
      const effectiveConnId = connectionId || resolved.connectionId;
      if (effectiveConnId) {
        try {
          targetConn = getConnection(db, effectiveConnId, { userId, includeSecret: true });
        } catch {}
      }

      const hasExplicitKey = Boolean(apiKey && !apiKey.includes('••••'));
      const effectiveKey = hasExplicitKey ? apiKey : targetConn?.apiKey || resolved.apiKey;
      let effectiveModel = model || resolved.model || 'openrouter/openrouter/free';
      if (effectiveModel === 'openrouter/free') {
        effectiveModel = 'openrouter/openrouter/free';
      } else if (effectiveModel === 'openrouter/auto') {
        effectiveModel = 'openrouter/openrouter/auto';
      }

      // An explicit value from the form wins (it may be unsaved), otherwise the
      // resolved connection or saved settings.
      const requestScoped = Boolean(apiKey || model || provider);
      const effectiveProvider =
        (targetConn ? targetConn.apiType : null) ||
        provider ||
        (requestScoped ? inferProviderFromModel(effectiveModel) : resolved.provider) ||
        'openrouter';
      const explicitBase =
        (targetConn ? targetConn.baseUrl : '') ||
        normalizeApiBase(apiBase) ||
        resolved.apiBase ||
        (requestScoped ? defaultBaseForProvider(effectiveProvider, effectiveModel) : '') ||
        '';
      const directBase = explicitBase || defaultBaseForProvider(effectiveProvider, effectiveModel);

      if (!effectiveKey) {
        return reply.code(400).send({
          success: false,
          provider: effectiveProvider,
          apiBase: explicitBase || directBase,
          error: registered
            ? 'No API key configured — go to Settings to add your LLM key.'
            : 'No API key provided or configured. Please enter an API key to test.',
        });
      }
      const startTime = Date.now();

      // Try LiteLLM test endpoint in tailor service if running
      const tailorPort = process.env.TAILOR_PORT || 8081;
      const resumeOpsUrl = `http://127.0.0.1:${tailorPort}`;
      try {
        const tailorPayload = {
          model: effectiveModel,
          api_key: effectiveKey,
          api_base: explicitBase || directBase,
        };
        const tailorResp = await safeFetch(`${resumeOpsUrl.replace(/\/$/, '')}/api/v1/test-llm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(10000),
          redirect: 'error',
          body: JSON.stringify(tailorPayload),
        });
        if (tailorResp.ok) {
          const data = await tailorResp.json();
          if (data.success) {
            return {
              success: true,
              latencyMs: data.latencyMs || Date.now() - startTime,
              model: effectiveModel,
              provider: effectiveProvider,
              apiBase: explicitBase || directBase,
              message:
                data.message ||
                `Connected successfully to ${effectiveModel} (${data.latencyMs || Date.now() - startTime}ms)`,
            };
          } else {
            return reply.code(400).send({
              success: false,
              latencyMs: data.latencyMs || Date.now() - startTime,
              provider: effectiveProvider,
              apiBase: explicitBase || directBase,
              error: data.error || 'LLM connection failed',
            });
          }
        }
      } catch (err) {
        if (err.name === 'TimeoutError' || err.name === 'AbortError') {
          return reply.code(504).send({
            success: false,
            provider: effectiveProvider,
            apiBase: explicitBase || directBase,
            error: 'Connection test to Tailor service timed out after 10 seconds',
          });
        }
        // Fallback to direct fetch only if Tailor service failed to connect / unreachable
      }

      if (!directBase) {
        return reply.code(400).send({
          success: false,
          provider: effectiveProvider,
          apiBase: '',
          error: effectiveProvider
            ? `No endpoint known for provider "${effectiveProvider}". Set an explicit base URL or route it through LiteLLM.`
            : 'No endpoint known for this model. Set an explicit base URL to test it.',
        });
      }

      // Direct provider call (no LiteLLM here): OpenRouter's native router IDs
      // are `openrouter/free` / `openrouter/auto`, without the LiteLLM
      // `openrouter/` provider prefix used everywhere else.
      let directModel = effectiveModel;
      if (directBase === 'https://openrouter.ai/api/v1') {
        if (effectiveModel === 'openrouter/openrouter/free') directModel = 'openrouter/free';
        else if (effectiveModel === 'openrouter/openrouter/auto') directModel = 'openrouter/auto';
      }

      try {
        const resp = await safeFetch(`${directBase}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${effectiveKey}`,
          },
          signal: AbortSignal.timeout(15000),
          redirect: 'error',
          body: JSON.stringify({
            model: directModel,
            messages: [{ role: 'user', content: 'Reply with the word OK.' }],
          }),
        });

        const latencyMs = Date.now() - startTime;
        if (resp.ok) {
          return {
            success: true,
            latencyMs,
            model: directModel,
            provider: effectiveProvider,
            apiBase: directBase,
            message: `Connected successfully to ${directModel} (${latencyMs}ms)`,
          };
        } else {
          const errorText = await resp.text().catch(() => '');
          return reply.code(resp.status).send({
            success: false,
            status: resp.status,
            latencyMs,
            provider: effectiveProvider,
            apiBase: directBase,
            error: `Endpoint returned HTTP ${resp.status}: ${errorText.slice(0, 300)}`,
          });
        }
      } catch (err) {
        const latencyMs = Date.now() - startTime;
        return reply.code(502).send({
          success: false,
          latencyMs,
          provider: effectiveProvider,
          apiBase: directBase,
          error: `Connection error: ${err.message}`,
        });
      }
    }
  );

  // Helper functions for safe, modular model discovery
  function trimTrailingSlashes(str) {
    let s = String(str || '');
    while (s.endsWith('/')) {
      s = s.slice(0, -1);
    }
    return s;
  }

  function isMatchingHost(urlStr, targetDomain) {
    if (!urlStr) return false;
    try {
      const hostname = new URL(urlStr).hostname.toLowerCase();
      return hostname === targetDomain || hostname.endsWith(`.${targetDomain}`);
    } catch {
      return false;
    }
  }

  function isOllamaUrl(urlStr) {
    if (!urlStr) return false;
    try {
      const u = new URL(urlStr);
      return u.port === '11434';
    } catch {
      return false;
    }
  }

  async function fetchOllamaModels(directBase) {
    const baseHost = trimTrailingSlashes(directBase || 'http://127.0.0.1:11434');
    const host = baseHost.endsWith('/v1') ? baseHost.slice(0, -3) : baseHost;
    const tagResp = await safeFetch(`${host}/api/tags`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    });
    if (!tagResp.ok) {
      const text = await tagResp.text().catch(() => '');
      return {
        status: tagResp.status,
        error: `Ollama endpoint returned HTTP ${tagResp.status}: ${text.slice(0, 200)}`,
        models: [],
      };
    }
    const data = await tagResp.json();
    const models = (data.models || []).map((m) => {
      const name = m.name || m.model || '';
      return { id: `ollama/${name}`, name };
    });
    return { status: 200, models };
  }

  async function fetchAnthropicModels(directBase, effectiveKey) {
    const base = trimTrailingSlashes(directBase || 'https://api.anthropic.com/v1');
    const endpoint = base.endsWith('/models') ? base : `${base}/models`;
    const resp = await safeFetch(endpoint, {
      headers: {
        'x-api-key': effectiveKey || '',
        'anthropic-version': '2023-06-01',
      },
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      return {
        status: resp.status,
        error: `Anthropic API returned HTTP ${resp.status}: ${text.slice(0, 200)}`,
        models: [],
      };
    }
    const data = await resp.json();
    const models = (data.data || []).map((m) => ({
      id: m.id,
      name: m.display_name || m.id,
    }));
    return { status: 200, models };
  }

  async function fetchGoogleModels(effectiveKey) {
    if (!effectiveKey) {
      return {
        status: 400,
        error: 'Google Gemini API key required to fetch models',
        models: [],
      };
    }
    const resp = await safeFetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(effectiveKey)}`,
      {
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      }
    );
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      return {
        status: resp.status,
        error: `Google API returned HTTP ${resp.status}: ${text.slice(0, 200)}`,
        models: [],
      };
    }
    const data = await resp.json();
    const models = (data.models || [])
      .filter((m) => m.name && (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => {
        const cleanId = m.name.replace(/^models\//, '');
        return { id: `gemini/${cleanId}`, name: m.displayName || cleanId };
      });
    return { status: 200, models };
  }

  async function fetchOpenAiCompatibleModels(directBase, effectiveProvider, effectiveKey) {
    const base = trimTrailingSlashes(directBase);
    const endpoint = base.endsWith('/models') ? base : `${base}/models`;
    const headers = { Accept: 'application/json' };
    if (effectiveKey) {
      headers.Authorization = `Bearer ${effectiveKey}`;
    }
    const resp = await safeFetch(endpoint, {
      headers,
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      return {
        status: resp.status,
        error: `Endpoint returned HTTP ${resp.status}: ${text.slice(0, 200)}`,
        models: [],
      };
    }
    const data = await resp.json();
    const list = Array.isArray(data) ? data : data.data || [];
    const models = list
      .filter((m) => {
        const id = String(m.id || '').toLowerCase();
        return (
          !id.includes('whisper') &&
          !id.includes('tts') &&
          !id.includes('dall-e') &&
          !id.includes('embedding') &&
          !id.includes('moderation')
        );
      })
      .map((m) => {
        const id = m.id;
        let formattedId = id;
        if (effectiveProvider === 'openrouter') {
          formattedId =
            id === 'openrouter/free' || id === 'openrouter/auto' || !id.startsWith('openrouter/')
              ? `openrouter/${id}`
              : id;
        } else if (effectiveProvider === 'groq' && !id.startsWith('groq/')) {
          formattedId = `groq/${id}`;
        } else if (effectiveProvider === 'deepseek' && !id.startsWith('deepseek/')) {
          formattedId = `deepseek/${id}`;
        }
        return { id: formattedId, name: m.name || m.id };
      });
    return { status: 200, models };
  }

  // In-memory cache for live fetched models: cacheKey -> { models: [...], expiresAt: timestamp }
  const modelsCache = new Map();
  const MODELS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

  function resolveModelsQueryConfig(
    db,
    rawFeature,
    userId,
    { connectionId, provider, apiKey, apiBase, logger }
  ) {
    const resolved = resolveFeatureLlmConfig(db, rawFeature, { userId });

    let targetConn = null;
    const effectiveConnId = connectionId || (!provider && !apiBase ? resolved.connectionId : null);
    if (effectiveConnId) {
      try {
        targetConn = getConnection(db, effectiveConnId, { userId, includeSecret: true });
      } catch (err) {
        logger?.warn?.({ err, effectiveConnId }, 'Failed to load LLM connection for fetch-models');
      }
      if (connectionId && !targetConn) {
        return { connectionNotFound: true };
      }
    }

    const hasExplicitKey = Boolean(apiKey && !apiKey.includes('••••'));
    const connProvider = targetConn
      ? targetConn.isBuiltIn
        ? targetConn.id.replace('conn_builtin_', '')
        : targetConn.apiType
      : '';
    const requestScoped = Boolean(hasExplicitKey || provider || apiBase);
    const effectiveProvider =
      (connectionId ? connProvider : null) ||
      (requestScoped
        ? provider || resolved.provider || ''
        : connProvider || resolved.provider || '');
    const explicitBase =
      normalizeApiBase(targetConn?.baseUrl) ||
      normalizeApiBase(apiBase) ||
      (requestScoped ? defaultBaseForProvider(effectiveProvider) : resolved.apiBase) ||
      '';
    const directBase = explicitBase || defaultBaseForProvider(effectiveProvider);

    let effectiveKey = '';
    if (hasExplicitKey) {
      effectiveKey = apiKey;
    } else if (targetConn?.apiKey) {
      effectiveKey = targetConn.apiKey;
    } else if (
      resolved.provider === effectiveProvider &&
      (!explicitBase || explicitBase === resolved.apiBase)
    ) {
      effectiveKey = resolved.apiKey;
    }

    return { effectiveProvider, directBase, effectiveKey };
  }

  async function dispatchFetchModels(effectiveProvider, directBase, effectiveKey) {
    if (effectiveProvider === 'ollama' || isOllamaUrl(directBase)) {
      return fetchOllamaModels(directBase);
    }
    if (effectiveProvider === 'anthropic' || isMatchingHost(directBase, 'anthropic.com')) {
      return fetchAnthropicModels(directBase, effectiveKey);
    }
    if (
      effectiveProvider === 'google' &&
      (!directBase || isMatchingHost(directBase, 'googleapis.com'))
    ) {
      return fetchGoogleModels(effectiveKey);
    }
    if (directBase) {
      return fetchOpenAiCompatibleModels(directBase, effectiveProvider, effectiveKey);
    }
    return {
      status: 400,
      error:
        'No endpoint or API key available to fetch models. Please configure a provider and API key or base URL.',
      models: [],
    };
  }

  // POST /api/v1/settings/fetch-models - Query live models from provider endpoint
  app.post(
    '/api/v1/settings/fetch-models',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;
      const userId = request.user.id;
      const {
        connectionId,
        provider,
        apiKey,
        apiBase,
        feature: rawFeature = 'gateway',
      } = request.body || {};
      const ALLOWED_FEATURES = new Set(['gateway', 'scorer', 'tailor', 'copilot']);
      if (!ALLOWED_FEATURES.has(rawFeature)) {
        return reply.code(400).send({ success: false, error: 'invalid feature' });
      }

      const { connectionNotFound, effectiveProvider, directBase, effectiveKey } =
        resolveModelsQueryConfig(db, rawFeature, userId, {
          connectionId,
          provider,
          apiKey,
          apiBase,
          logger: request.log,
        });
      if (connectionNotFound) {
        return reply.code(404).send({
          success: false,
          error: `Connection not found: ${connectionId}`,
          models: [],
        });
      }

      // Check user-isolated in-memory cache
      const cacheKey = `${userId}|${rawFeature}|${effectiveProvider}|${directBase}`;
      const cached = modelsCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now() && cached.credential === effectiveKey) {
        return { success: true, models: cached.models, cached: true };
      }

      try {
        const result = await dispatchFetchModels(effectiveProvider, directBase, effectiveKey);

        if (result.status !== 200) {
          return reply.code(result.status).send({
            success: false,
            error: result.error || 'Failed to fetch models',
            models: [],
          });
        }

        const models = result.models || [];
        if (models.length > 0) {
          modelsCache.set(cacheKey, {
            models,
            credential: effectiveKey,
            expiresAt: Date.now() + MODELS_CACHE_TTL_MS,
          });
        }

        return { success: true, models, cached: false };
      } catch (err) {
        return reply.code(502).send({
          success: false,
          error: `Failed to fetch models: ${err.message}`,
          models: [],
        });
      }
    }
  );

  // --- AUTHENTICATION ROUTES ---

  // GET /api/v1/auth/registration
  app.get(
    '/api/v1/auth/registration',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      return getRegistrationStatus();
    }
  );

  // POST /api/v1/auth/register
  app.post(
    '/api/v1/auth/register',
    {
      config: {
        rateLimit: {
          max: 15,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 15,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 15)) return;
      if (!getRegistrationStatus().open) {
        return reply.code(403).send({ error: 'registration is currently closed' });
      }
      const { email, password, name = '' } = request.body || {};
      if (!email || !password) {
        return reply.code(400).send({ error: 'email and password are required' });
      }
      if (typeof password !== 'string' || password.length < 6) {
        return reply.code(400).send({ error: 'password must be at least 6 characters' });
      }

      const normalizedEmail = String(email).trim().toLowerCase();
      const passwordHash = await hashPassword(password);
      const userId = `usr_${randomUUID()}`;
      const apiKey = generateApiKey();
      const now = Date.now();

      let isAdmin = false;
      try {
        db.transaction(() => {
          if (!getRegistrationStatus().open) throw new Error('registration is currently closed');
          const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
          if (existing) throw new Error('email already registered');
          isAdmin = !db.prepare('SELECT 1 FROM users LIMIT 1').get();
          db.prepare(
            'INSERT INTO users (id, email, password_hash, name, api_key, is_admin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(
            userId,
            normalizedEmail,
            passwordHash,
            name || normalizedEmail.split('@')[0],
            apiKey,
            isAdmin ? 1 : 0,
            now,
            now
          );
        })();
      } catch (err) {
        if (err.message === 'registration is currently closed') {
          return reply.code(403).send({ error: err.message });
        }
        if (err.message === 'email already registered') {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }

      const user = {
        id: userId,
        email: normalizedEmail,
        name: name || normalizedEmail.split('@')[0],
        apiKey,
        isAdmin,
      };
      const token = createToken({ userId, email: normalizedEmail }, jwtSecret);

      return reply.code(201).send({ user, token });
    }
  );

  // POST /api/v1/auth/login
  app.post(
    '/api/v1/auth/login',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 10,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 10)) return;
      const { email, password } = request.body || {};
      if (!email || !password) {
        return reply.code(400).send({ error: 'email and password are required' });
      }

      const normalizedEmail = String(email).trim().toLowerCase();
      const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);
      if (!userRow) {
        return reply.code(401).send({ error: 'invalid email or password' });
      }

      const isValid = await verifyPassword(password, userRow.password_hash);
      if (!isValid) {
        return reply.code(401).send({ error: 'invalid email or password' });
      }

      const user = {
        id: userRow.id,
        email: userRow.email,
        name: userRow.name,
        apiKey: userRow.api_key,
        isAdmin: Boolean(userRow.is_admin),
      };
      const token = createToken({ userId: userRow.id, email: userRow.email }, jwtSecret);

      return { user, token };
    }
  );

  // GET /api/v1/auth/me
  app.get('/api/v1/auth/me', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    return { user: request.user };
  });

  app.get(
    '/api/v1/admin/registration',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!requireAdmin(request, reply)) return;
      return getRegistrationStatus();
    }
  );

  app.put(
    '/api/v1/admin/registration',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!requireAdmin(request, reply)) return;
      if (getRegistrationStatus().environmentLocked) {
        return reply
          .code(409)
          .send({ error: 'registration is locked by REGISTRATION_MODE=disabled' });
      }
      const { open } = request.body || {};
      if (typeof open !== 'boolean') {
        return reply.code(400).send({ error: 'open must be a boolean' });
      }
      db.prepare(
        `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('registration_open', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(String(open), Date.now());
      return getRegistrationStatus();
    }
  );

  // POST /api/v1/auth/api-key/rotate
  app.post('/api/v1/auth/api-key/rotate', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const newKey = generateApiKey();
    const now = Date.now();

    db.prepare('UPDATE users SET api_key = ?, updated_at = ? WHERE id = ?').run(
      newKey,
      now,
      request.user.id
    );

    return { apiKey: newKey };
  });

  // --- MASTER RESUME THEME PREVIEW ---

  // Chromium-backed, so keep it cheap per client: every miss costs a render.
  const MASTER_RESUME_PREVIEW_RATE_LIMIT = 20;
  const THEME_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

  function resolveUserResume(userId) {
    const active = getActiveResume(db, userId);
    if (active?.resume) return active.resume;
    const allResumes = getUserResumes(db, userId);
    if (allResumes.length > 0 && allResumes[0].resume) return allResumes[0].resume;
    return null;
  }

  // Preview the user's draft or saved active resume through the tailor service.
  async function proxyMasterResumePreview(request, reply, resumeOverride) {
    const requestedTheme = request.query?.theme || request.body?.theme || 'jsonresume-theme-folio';
    if (!THEME_SLUG_PATTERN.test(requestedTheme)) {
      return reply.code(400).send({ error: 'invalid_theme', message: 'Unsupported theme name.' });
    }
    const requestedPageMode =
      request.query?.page_mode ||
      request.body?.page_mode ||
      getEffectiveSetting(db, 'tailor_page_mode', process.env, request.user.id) ||
      'single';
    if (requestedPageMode !== 'single' && requestedPageMode !== 'multi') {
      return reply
        .code(400)
        .send({ error: 'invalid_page_mode', message: "page_mode must be 'single' or 'multi'." });
    }

    const resumeData = resumeOverride || resolveUserResume(request.user.id);
    if (!resumeData) {
      return reply.code(400).send({
        error: 'resume_missing',
        message: 'Save a master resume before previewing themes.',
      });
    }

    const resumeWithPageMode = {
      ...resumeData,
      meta: {
        ...(resumeData.meta && typeof resumeData.meta === 'object' ? resumeData.meta : {}),
        singlePage: requestedPageMode !== 'multi',
        multiPage: requestedPageMode === 'multi',
      },
    };

    const tailorPort = process.env.TAILOR_PORT || 8081;
    const resumeOpsUrl = `http://127.0.0.1:${tailorPort}`.replace(/\/$/, '');

    try {
      const resp = await safeFetch(
        `${resumeOpsUrl}/api/v1/master-resume/preview-pdf?theme=${encodeURIComponent(requestedTheme)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(60000),
          redirect: 'error',
          body: JSON.stringify({ resume: resumeWithPageMode, theme: requestedTheme }),
        }
      );

      if (!resp.ok) {
        const errorText = await resp.text().catch(() => '');
        let body = null;
        try {
          body = JSON.parse(errorText);
        } catch {
          // Upstream returned plain text; fall back to it below.
        }
        return reply.code(resp.status).send({
          error: body?.message || body?.error || errorText || 'Failed to render preview PDF',
          code: body?.code,
        });
      }

      const pdfBuffer = Buffer.from(await resp.arrayBuffer());
      return (
        reply
          .header('Content-Type', 'application/pdf')
          .header('Content-Disposition', `inline; filename="master-resume-${requestedTheme}.pdf"`)
          // Previews are per-resume; a cached copy would hide edits made since.
          .header('Cache-Control', 'no-store')
          .send(pdfBuffer)
      );
    } catch (err) {
      request.log.error(err, 'Failed to proxy master-resume preview-pdf');
      return reply.code(500).send({ error: 'Failed to generate resume preview' });
    }
  }

  const masterResumePreviewRouteOptions = {
    config: { rateLimit: { max: MASTER_RESUME_PREVIEW_RATE_LIMIT, timeWindow: '1 minute' } },
    rateLimit: { max: MASTER_RESUME_PREVIEW_RATE_LIMIT, timeWindow: '1 minute' },
  };

  // GET renders the saved resume (simple links); POST accepts a draft payload.
  app.get(
    '/api/v1/master-resume/preview-pdf',
    masterResumePreviewRouteOptions,
    async (request, reply) => {
      if (!checkRateLimit(request, reply, MASTER_RESUME_PREVIEW_RATE_LIMIT)) return;
      if (!authenticate(request, reply)) return;
      return proxyMasterResumePreview(request, reply);
    }
  );

  app.post(
    '/api/v1/master-resume/preview-pdf',
    masterResumePreviewRouteOptions,
    async (request, reply) => {
      if (!checkRateLimit(request, reply, MASTER_RESUME_PREVIEW_RATE_LIMIT)) return;
      if (!authenticate(request, reply)) return;
      const draft = request.body?.resume;
      return proxyMasterResumePreview(
        request,
        reply,
        draft && typeof draft === 'object' ? draft : undefined
      );
    }
  );

  // GET /api/v1/resumes
  app.get('/api/v1/resumes', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const resumes = getUserResumes(db, request.user.id);
    return { resumes };
  });

  // GET /api/v1/resumes/active
  app.get('/api/v1/resumes/active', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const active = getActiveResume(db, request.user.id);
    return { resume: active };
  });

  // POST /api/v1/resumes
  app.post('/api/v1/resumes', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const { title, resumeJson, setActive } = request.body || {};
    if (!resumeJson) {
      return reply.code(400).send({ error: 'resumeJson is required' });
    }

    try {
      const saved = saveUserResume(db, {
        userId: request.user.id,
        title: title || 'Master Resume',
        resumeJson,
        setActive: setActive !== false,
      });
      return reply.code(201).send({ resume: saved });
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
  });

  // PUT /api/v1/resumes/:id/active
  app.put('/api/v1/resumes/:id/active', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const { id } = request.params;
    const success = setActiveResume(db, { userId: request.user.id, resumeId: id });
    if (!success) {
      return reply.code(404).send({ error: 'resume not found' });
    }
    return { ok: true };
  });

  // DELETE /api/v1/resumes/:id
  app.delete('/api/v1/resumes/:id', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const { id } = request.params;
    const success = deleteUserResume(db, { userId: request.user.id, resumeId: id });
    if (!success) {
      return reply.code(404).send({ error: 'resume not found' });
    }
    return { ok: true };
  });

  // PATCH /api/v1/resumes/:id
  app.patch(
    '/api/v1/resumes/:id',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!authenticate(request, reply)) return;
      const { id } = request.params;
      const { title, resumeJson } = request.body || {};

      if (title === undefined && resumeJson === undefined) {
        return reply.code(400).send({ error: 'Either title or resumeJson must be provided' });
      }

      try {
        const updated = updateUserResume(db, {
          userId: request.user.id,
          resumeId: id,
          title,
          resumeJson,
        });

        if (!updated) {
          return reply.code(404).send({ error: 'resume not found' });
        }

        return { resume: updated };
      } catch (err) {
        return reply.code(400).send({ error: err.message });
      }
    }
  );

  // GET /api/v1/facts
  app.get(
    '/api/v1/facts',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!authenticate(request, reply)) return;
      const activeOnly = request.query?.active === 'true' || request.query?.active === '1';
      const facts = getUserFacts(db, request.user.id, { activeOnly });
      return { facts };
    }
  );

  // POST /api/v1/facts
  app.post(
    '/api/v1/facts',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!authenticate(request, reply)) return;
      const { category, factText, isActive } = request.body || {};
      if (!factText || typeof factText !== 'string' || !factText.trim()) {
        return reply.code(400).send({ error: 'factText is required and must be non-empty' });
      }

      try {
        const fact = createUserFact(db, {
          userId: request.user.id,
          category,
          factText,
          isActive: isActive !== false,
        });
        return reply.code(201).send({ fact });
      } catch (err) {
        return reply.code(400).send({ error: err.message });
      }
    }
  );

  // PATCH /api/v1/facts/:id
  app.patch(
    '/api/v1/facts/:id',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!authenticate(request, reply)) return;
      const { id } = request.params;
      const { category, factText, isActive } = request.body || {};

      if (category === undefined && factText === undefined && isActive === undefined) {
        return reply
          .code(400)
          .send({ error: 'At least one field (category, factText, isActive) is required' });
      }

      try {
        const updated = updateUserFact(db, {
          userId: request.user.id,
          factId: id,
          category,
          factText,
          isActive,
        });

        if (!updated) {
          return reply.code(404).send({ error: 'fact not found' });
        }

        return { fact: updated };
      } catch (err) {
        return reply.code(400).send({ error: err.message });
      }
    }
  );

  // DELETE /api/v1/facts/:id
  app.delete(
    '/api/v1/facts/:id',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!authenticate(request, reply)) return;
      const { id } = request.params;
      const success = deleteUserFact(db, { userId: request.user.id, factId: id });
      if (!success) {
        return reply.code(404).send({ error: 'fact not found' });
      }
      return { ok: true };
    }
  );

  // POST /api/v1/resumes/parse-raw - AI-assisted raw text/markdown to JSON Resume v1.0.0
  app.post(
    '/api/v1/resumes/parse-raw',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;

      const body = request.body || {};
      const text = typeof body.text === 'string' ? body.text : '';
      if (!text || text.trim().length < 20) {
        return reply.code(400).send({
          error: 'Resume text is too short or empty. Please provide resume text or markdown.',
        });
      }
      if (text.length > 50000) {
        return reply.code(400).send({
          error: 'Resume text is too large (maximum 50,000 characters).',
        });
      }

      try {
        const userId = request.user.id;
        const registered = isRegisteredUser(db, userId);
        const keySetting = getEffectiveSettingWithSource(db, 'default_llm_api_key', { userId });
        const apiKey = registered
          ? keySetting.source === 'user'
            ? keySetting.value
            : ''
          : keySetting.value;

        const model =
          getEffectiveSetting(db, 'default_llm_model', process.env, userId) ||
          'openrouter/openrouter/free';
        const apiBase = getEffectiveSetting(db, 'default_llm_api_base', process.env, userId) || '';

        const parsed = await parseResumeText({
          text,
          model,
          apiKey,
          apiBase,
          suppressEnvKeyFallback: registered,
        });

        return { ok: true, resumeJson: parsed };
      } catch (err) {
        request.log.error(err, 'Failed to parse resume text');
        return reply.code(500).send({ error: `Failed to parse resume: ${err.message}` });
      }
    }
  );

  // POST /api/v1/resumes/suggest-roles - AI-assisted role keyword synthesis
  app.post(
    '/api/v1/resumes/suggest-roles',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;

      const body = request.body || {};
      let targetResume = body.resume;

      if (body.resumeId) {
        const resumes = getUserResumes(db, request.user.id);
        const match = resumes.find((r) => r.id === body.resumeId);
        if (!match) {
          return reply.code(404).send({ error: 'Resume not found' });
        }
        targetResume = match.resume;
      } else if (!targetResume) {
        const active = getActiveResume(db, request.user.id);
        if (active?.resume) {
          targetResume = active.resume;
        }
      }

      if (!targetResume || typeof targetResume !== 'object') {
        return reply.code(400).send({
          error:
            'No active master resume found. Please provide a resume or activate a master resume.',
        });
      }

      try {
        const userId = request.user.id;
        const registered = isRegisteredUser(db, userId);
        const resolved = resolveFeatureLlmConfig(db, 'copilot', { userId });
        const apiKey = resolved.apiKey || '';
        const model = resolved.model || 'openrouter/openrouter/free';
        const apiBase = resolved.apiBase || '';

        const result = await suggestRolesFromResume({
          resume: targetResume,
          model,
          apiKey,
          apiBase,
          suppressEnvKeyFallback: registered,
        });

        return result;
      } catch (err) {
        request.log.error(err, 'Failed to suggest roles from resume');
        return reply.code(500).send({ error: `Failed to suggest roles: ${err.message}` });
      }
    }
  );

  // --- JOB INGEST & QUERY ROUTES (MULTI-TENANT) ---

  // POST /api/v1/jobs/parse-jd - Client-side JD parser (zero server web fetching)
  app.post('/api/v1/jobs/parse-jd', async (request, reply) => {
    if (!authenticate(request, reply)) return;

    const body = request.body || {};
    const text =
      typeof body.text === 'string'
        ? body.text
        : typeof body.rawText === 'string'
          ? body.rawText
          : '';
    const markdown =
      typeof body.markdown === 'string'
        ? body.markdown
        : typeof body.rawMarkdown === 'string'
          ? body.rawMarkdown
          : '';
    const url = typeof body.url === 'string' ? body.url : '';

    const content = markdown || text;
    if (!content || content.trim().length < 15) {
      return reply.code(400).send({
        error:
          'Job content is too short or missing. Please provide at least a few lines of job description text or markdown.',
      });
    }

    try {
      const userId = request.user.id;
      const registered = isRegisteredUser(db, userId);
      // BYOK: a registered user may only parse with their own key — never a
      // shared one. Credentials resolve as a unit so the key is never sent to
      // another scope's base URL.
      const llm = resolveFeatureLlmConfig(db, 'scorer', { userId });
      const apiKey = llm.apiKey;
      const model = llm.model || 'openrouter/openrouter/free';
      const apiBase = llm.apiBase || '';
      const parsed = await parseJobDescription({
        text,
        markdown,
        url,
        model,
        apiKey,
        apiBase,
        suppressEnvKeyFallback: registered,
      });
      return { ok: true, job: parsed };
    } catch (err) {
      request.log.error(err, 'Failed to parse job description');
      return reply.code(500).send({ error: `Failed to parse job description: ${err.message}` });
    }
  });

  registerSpray(app, db, authenticate, checkRateLimit);
  // POST /api/v1/jobs/ingest
  app.post('/api/v1/jobs/ingest', async (request, reply) => {
    if (!authenticate(request, reply)) return;

    const body = request.body;
    const jobs = Array.isArray(body) ? body : body?.jobs;
    if (!Array.isArray(jobs)) {
      return reply
        .code(400)
        .send({ error: 'body must be a JSON array of jobs or { jobs: [...] }' });
    }
    if (jobs.length === 0) {
      return reply.code(400).send({ error: 'body must not be empty' });
    }
    if (jobs.length > 200) {
      return reply.code(400).send({ error: 'batch size exceeds maximum of 200 jobs' });
    }

    const rows = [];
    for (const raw of jobs) {
      let row;
      try {
        row = normalizeJob({ ...raw, fingerprint: fingerprintFor(raw) });
      } catch (err) {
        return reply.code(400).send({ error: `invalid job: ${err.message}` });
      }

      // Clean existing description boilerplate
      if (row.description) {
        row.description = cleanBoilerplate(row.description);
      }

      const descTrimmed = (row.description || '').trim();
      const isTruncated =
        !descTrimmed ||
        descTrimmed.length < 250 ||
        /(\.\.\.|…)\s*(see more|read more|view more)?\s*$/i.test(descTrimmed) ||
        /\b(see more|read more)\s*$/i.test(descTrimmed);

      if (isTruncated && row.url && /^https?:\/\//i.test(row.url)) {
        row._needsFetch = true;
      }

      rows.push(row);
    }

    let ingested = 0;
    let deduped = 0;
    const ids = [];
    const userId = request.user.id;
    const now = Date.now();
    const repostThresholdDays = getEffectiveSetting(db, 'repost_threshold_days') ?? 45;

    db.transaction(() => {
      for (const row of rows) {
        const needsFetch = row._needsFetch;
        delete row._needsFetch;

        const normComp = normalizeCompany(row.company);
        const candidates = normComp
          ? db
              .prepare(
                'SELECT id, title, company, posted_at, created_at, url FROM jobs WHERE company LIKE ? OR company = ? COLLATE NOCASE'
              )
              .all(`${normComp}%`, row.company)
          : db
              .prepare(
                'SELECT id, title, company, posted_at, created_at, url FROM jobs WHERE company = ? COLLATE NOCASE'
              )
              .all(row.company);

        const companyHistory = normComp
          ? candidates.filter((c) => normalizeCompany(c.company) === normComp)
          : candidates;

        const analysis = analyzeRepost(row, companyHistory, { repostThresholdDays });
        row.repost_status = JSON.stringify(analysis);
        row.repost_confidence = analysis.confidence || 'none';

        const { id, deduped: dup } = insertIfNew(db, row);
        ids.push(id);
        if (dup) deduped += 1;
        else ingested += 1;

        // Associate job with user in user_jobs
        if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
          const ujId = `uj_${userId}_${id}`;
          db.prepare(
            `INSERT INTO user_jobs (id, user_id, job_id, fit_score, fit_notes, status, tailored_resume_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, job_id) DO NOTHING`
          ).run(ujId, userId, id, null, null, 'new', null, now, now);
        }

        // Asynchronously enqueue task for companion extension if JD is missing/truncated
        if (needsFetch && userId) {
          try {
            enqueueTask(db, {
              userId,
              type: 'FETCH_JOB_PAGE',
              jobId: id,
              url: row.url,
            });
          } catch {}
        }
      }
    })();

    return { ingested, deduped, ids };
  });

  // GET /api/v1/jobs - Query jobs for authenticated user
  app.get(
    '/api/v1/jobs',
    {
      config: {
        rateLimit: {
          max: 120,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 120,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 120)) return;
      if (!authenticate(request, reply)) return;

      const {
        status,
        source,
        company,
        min_score,
        ingested_within_days,
        search,
        sort_by = 'created_at',
        order = 'desc',
        limit = 100,
        offset = 0,
      } = request.query || {};
      const userId = request.user.id;
      const isMultiTenant = Boolean(userId && userId !== 'legacy-admin' && userId !== 'dev-user');
      const sortDirection = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
      const rawLimit = Number.parseInt(String(limit), 10);
      const parsedLimit = Number.isNaN(rawLimit) ? 100 : Math.min(Math.max(1, rawLimit), 1000);
      const rawOffset = Number.parseInt(String(offset), 10);
      const parsedOffset = Number.isNaN(rawOffset) ? 0 : Math.max(0, rawOffset);

      let fromClause;
      let whereClause;
      const whereParams = [];

      if (isMultiTenant) {
        fromClause = `
        FROM user_jobs uj
        JOIN jobs j ON uj.job_id = j.id
      `;
        whereClause = 'WHERE uj.user_id = ?';
        whereParams.push(userId);
      } else {
        fromClause = 'FROM jobs';
        whereClause = 'WHERE 1=1';
      }

      if (status && status !== 'all') {
        whereClause += isMultiTenant ? ' AND uj.status = ?' : ' AND status = ?';
        whereParams.push(status);
      }
      if (source) {
        whereClause += isMultiTenant ? ' AND j.source = ?' : ' AND source = ?';
        whereParams.push(source);
      }
      if (company && String(company).trim()) {
        whereClause += isMultiTenant
          ? ' AND j.company = ? COLLATE NOCASE'
          : ' AND company = ? COLLATE NOCASE';
        whereParams.push(String(company).trim());
      }
      if (min_score !== undefined && min_score !== '') {
        whereClause += isMultiTenant ? ' AND uj.fit_score >= ?' : ' AND fit_score >= ?';
        whereParams.push(Number(min_score));
      }
      if (ingested_within_days !== undefined && ingested_within_days !== '') {
        const parsedDays = Number(ingested_within_days);
        if (Number.isFinite(parsedDays) && parsedDays > 0 && parsedDays <= 3650) {
          const cutoff = Date.now() - parsedDays * 86_400_000;
          whereClause += isMultiTenant
            ? ' AND COALESCE(uj.created_at, j.created_at) >= ?'
            : ' AND created_at >= ?';
          whereParams.push(cutoff);
        }
      }
      if (search) {
        whereClause += isMultiTenant
          ? ' AND (j.title LIKE ? OR j.company LIKE ? OR j.description LIKE ?)'
          : ' AND (title LIKE ? OR company LIKE ? OR description LIKE ?)';
        const term = `%${search}%`;
        whereParams.push(term, term, term);
      }

      const idTieBreaker = isMultiTenant ? 'j.id ASC' : 'id ASC';
      let orderClause = isMultiTenant
        ? `ORDER BY uj.created_at DESC, ${idTieBreaker}`
        : `ORDER BY created_at DESC, ${idTieBreaker}`;
      if (sort_by === 'fit_score') {
        orderClause = isMultiTenant
          ? `ORDER BY (uj.fit_score IS NULL), uj.fit_score ${sortDirection}, uj.created_at DESC, ${idTieBreaker}`
          : `ORDER BY (fit_score IS NULL), fit_score ${sortDirection}, created_at DESC, ${idTieBreaker}`;
      } else if (sort_by === 'created_at') {
        orderClause = `ORDER BY ${isMultiTenant ? 'uj.created_at' : 'created_at'} ${sortDirection}, ${idTieBreaker}`;
      } else if (sort_by === 'updated_at') {
        orderClause = `ORDER BY ${isMultiTenant ? 'uj.updated_at' : 'updated_at'} ${sortDirection}, ${idTieBreaker}`;
      } else if (sort_by === 'title') {
        orderClause = `ORDER BY ${isMultiTenant ? 'j.title' : 'title'} COLLATE NOCASE ${sortDirection}, ${idTieBreaker}`;
      } else if (sort_by === 'company') {
        orderClause = `ORDER BY ${isMultiTenant ? 'j.company' : 'company'} COLLATE NOCASE ${sortDirection}, ${idTieBreaker}`;
      } else if (sort_by === 'status') {
        orderClause = `ORDER BY ${isMultiTenant ? 'uj.status' : 'status'} ${sortDirection}, ${idTieBreaker}`;
      }

      const selectClause = isMultiTenant
        ? `SELECT 
          j.id, j.title, j.company, j.location, j.url, j.source, j.posted_at, j.description, j.fingerprint, j.liveness,
          j.repost_status, j.repost_confidence,
          COALESCE(uj.fit_score, j.fit_score) as fit_score,
          COALESCE(uj.fit_notes, j.fit_notes) as fit_notes,
          COALESCE(uj.status, j.status) as status,
          COALESCE(uj.tailored_resume_id, j.tailored_resume_id) as tailored_resume_id,
          COALESCE(uj.created_at, j.created_at) as created_at,
          COALESCE(uj.updated_at, j.updated_at) as updated_at`
        : 'SELECT *';

      const countRow = db
        .prepare(`SELECT COUNT(*) as total ${fromClause} ${whereClause}`)
        .get(...whereParams);
      const total = Number(countRow?.total ?? 0);

      const query = `${selectClause} ${fromClause} ${whereClause} ${orderClause} LIMIT ? OFFSET ?`;
      const jobs = db.prepare(query).all(...whereParams, parsedLimit, parsedOffset);
      return { jobs, total, limit: parsedLimit, offset: parsedOffset };
    }
  );

  // GET /api/v1/jobs/:id - Get a single job by id
  app.get('/api/v1/jobs/:id', async (request, reply) => {
    if (!authenticate(request, reply)) return;

    const { id } = request.params;
    const userId = request.user.id;

    let job;
    if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
      job = db
        .prepare(
          `SELECT 
            j.id, j.title, j.company, j.location, j.url, j.source, j.posted_at, j.description, j.fingerprint, j.liveness,
            j.repost_status, j.repost_confidence,
            COALESCE(uj.fit_score, j.fit_score) as fit_score,
            COALESCE(uj.fit_notes, j.fit_notes) as fit_notes,
            COALESCE(uj.status, j.status) as status,
            COALESCE(uj.tailored_resume_id, j.tailored_resume_id) as tailored_resume_id,
            COALESCE(uj.created_at, j.created_at) as created_at,
            COALESCE(uj.updated_at, j.updated_at) as updated_at
          FROM user_jobs uj
          JOIN jobs j ON uj.job_id = j.id
          WHERE uj.user_id = ? AND j.id = ?`
        )
        .get(userId, id);
    } else {
      job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
    }

    if (!job) {
      return reply.code(404).send({ error: 'job not found' });
    }
    const application = getApplicationSubmission(db, { userId, jobId: id });
    if (application) job.application = application;
    return { job };
  });

  // POST /api/v1/jobs/:id/decant & /api/v1/jobs/:id/fetch-jd - Asynchronously queue JD extraction for companion
  const handleQueueDecant = async (request, reply) => {
    if (!authenticate(request, reply)) return;

    const { id } = request.params;
    if (!canAccessJob(request.user.id, id)) {
      return reply.code(404).send({ error: 'job not found' });
    }
    const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
    if (!job) {
      return reply.code(404).send({ error: 'job not found' });
    }

    if (!job.url || !/^https?:\/\//i.test(job.url)) {
      return reply.code(400).send({ error: 'job has no valid URL to fetch' });
    }

    try {
      const task = enqueueTask(db, {
        userId: request.user.id,
        type: 'FETCH_JOB_PAGE',
        jobId: job.id,
        url: job.url,
      });

      return reply.code(202).send({
        ok: true,
        status: 'queued',
        taskId: task.id,
        message: 'Job extraction queued for companion extension',
        job,
      });
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
  };

  app.post('/api/v1/jobs/:id/decant', handleQueueDecant);
  app.post('/api/v1/jobs/:id/fetch-jd', handleQueueDecant);

  // POST /api/v1/jobs/:id/check-liveness - Asynchronously queue liveness check for companion
  app.post('/api/v1/jobs/:id/check-liveness', async (request, reply) => {
    if (!authenticate(request, reply)) return;

    const { id } = request.params;
    if (!canAccessJob(request.user.id, id)) {
      return reply.code(404).send({ error: 'job not found' });
    }
    const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
    if (!job) {
      return reply.code(404).send({ error: 'job not found' });
    }

    if (!job.url || !/^https?:\/\//i.test(job.url)) {
      return reply.code(400).send({ error: 'job has no valid URL to check' });
    }

    try {
      const task = enqueueTask(db, {
        userId: request.user.id,
        type: 'CHECK_LIVENESS',
        jobId: job.id,
        url: job.url,
      });

      return reply.code(202).send({
        ok: true,
        status: 'queued',
        taskId: task.id,
        message: 'Liveness check queued for companion extension',
        job,
      });
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
  });

  // --- Relay / Companion Routes ---

  // GET /api/v1/relay/status - Companion connection & queue status
  app.get('/api/v1/relay/status', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const status = getRelayStatus(db, request.user.id);
    return { ok: true, relay: status };
  });

  // GET /api/v1/relay/tasks/lease - Lease next available task for companion
  app.get(
    '/api/v1/relay/tasks/lease',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;
      const task = leaseNextTask(db, { userId: request.user.id, leaseDurationMs: 30000 });
      return { ok: true, task };
    }
  );

  // POST /api/v1/relay/tasks/:id/fulfill - Companion delivers task result
  app.post(
    '/api/v1/relay/tasks/:id/fulfill',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;
      const { id } = request.params;
      const { leaseToken, result, error } = request.body || {};

      try {
        const outcome = fulfillTask(db, {
          taskId: id,
          leaseToken,
          result,
          error,
          userId: request.user.id,
        });
        return { ok: true, ...outcome };
      } catch (err) {
        return reply.code(400).send({ error: err.message });
      }
    }
  );

  // GET /api/v1/relay/tasks/:id - Check status of a specific task
  app.get(
    '/api/v1/relay/tasks/:id',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;
      const { id } = request.params;
      const task = getTaskStatus(db, id, request.user.id);
      if (!task) {
        return reply.code(404).send({ error: 'task not found' });
      }
      return { ok: true, task };
    }
  );

  // POST /api/v1/jobs/:id/sanitize - Clean existing JD content with LLM (no server-side scraping)
  app.post(
    '/api/v1/jobs/:id/sanitize',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      if (!canAccessJob(request.user.id, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }
      const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
      if (!job) {
        return reply.code(404).send({ error: 'job not found' });
      }

      const rawContent = (job.description || '').trim();

      if (!rawContent || rawContent.length < 15) {
        if (job.url && /^https?:\/\//i.test(job.url)) {
          try {
            const task = enqueueTask(db, {
              userId: request.user.id,
              type: 'FETCH_JOB_PAGE',
              jobId: job.id,
              url: job.url,
            });
            return reply.code(202).send({
              ok: true,
              status: 'queued',
              taskId: task.id,
              message:
                'Job description is missing or too short. Extraction queued for companion extension.',
            });
          } catch (err) {
            return reply.code(400).send({ error: err.message });
          }
        }
        return reply.code(422).send({
          error:
            'Unable to retrieve sufficient job description content. URL is missing or invalid.',
        });
      }

      try {
        const parsed = await parseJobDescription({
          text: rawContent,
          url: job.url,
        });

        const now = Date.now();
        const userId = request.user.id;

        const title =
          parsed.title &&
          parsed.title !== 'Job Opportunity' &&
          !/^\d+\s+notifications?$/i.test(parsed.title)
            ? parsed.title
            : job.title;
        const company =
          parsed.company && parsed.company !== 'Company' ? parsed.company : job.company;
        const location = parsed.location || job.location;
        const description = parsed.description || rawContent;

        db.prepare(
          'UPDATE jobs SET title = ?, company = ?, location = ?, description = ?, updated_at = ? WHERE id = ?'
        ).run(title, company, location, description, now, id);

        if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
          db.prepare(
            "UPDATE user_jobs SET fit_score = NULL, fit_notes = NULL, status = 'new', updated_at = ? WHERE job_id = ? AND user_id = ?"
          ).run(now, id, userId);
        }

        const updatedJob = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
        return { ok: true, job: updatedJob, parsed };
      } catch (err) {
        return reply.code(500).send({ error: `Sanitization failed: ${err.message}` });
      }
    }
  );

  // PATCH /api/v1/jobs/:id - Update job status or description
  app.patch(
    '/api/v1/jobs/:id',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      const { status, description } = request.body || {};
      if (!status && description === undefined) {
        return reply.code(400).send({ error: 'status or description is required' });
      }

      const now = Date.now();
      const userId = request.user.id;

      if (!canAccessJob(userId, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      if (description !== undefined) {
        db.prepare('UPDATE jobs SET description = ?, updated_at = ? WHERE id = ?').run(
          description,
          now,
          id
        );
        if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
          db.prepare(
            "UPDATE user_jobs SET fit_score = NULL, fit_notes = NULL, status = 'new', updated_at = ? WHERE job_id = ? AND user_id = ?"
          ).run(now, id, userId);
        }
      }

      if (status) {
        if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
          const currentRow = db
            .prepare('SELECT furthest_stage FROM user_jobs WHERE job_id = ? AND user_id = ?')
            .get(id, userId);
          const nextFurthest = advanceFurthestStage(currentRow?.furthest_stage ?? null, status);
          const info = db
            .prepare(
              'UPDATE user_jobs SET status = ?, furthest_stage = ?, updated_at = ? WHERE job_id = ? AND user_id = ?'
            )
            .run(status, nextFurthest, now, id, userId);

          if (info.changes === 0) {
            return reply.code(404).send({ error: 'job not found' });
          }
        } else {
          const info = db
            .prepare('UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?')
            .run(status, now, id);

          if (info.changes === 0) {
            return reply.code(404).send({ error: 'job not found' });
          }
        }
      }

      let job;
      if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
        job = db
          .prepare(
            `SELECT 
              j.id, j.title, j.company, j.location, j.url, j.source, j.posted_at, j.description, j.fingerprint, j.liveness,
              j.repost_status, j.repost_confidence,
              COALESCE(uj.fit_score, j.fit_score) as fit_score,
              COALESCE(uj.fit_notes, j.fit_notes) as fit_notes,
              COALESCE(uj.status, j.status) as status,
              COALESCE(uj.tailored_resume_id, j.tailored_resume_id) as tailored_resume_id,
              COALESCE(uj.created_at, j.created_at) as created_at,
              COALESCE(uj.updated_at, j.updated_at) as updated_at
            FROM user_jobs uj
            JOIN jobs j ON uj.job_id = j.id
            WHERE uj.user_id = ? AND j.id = ?`
          )
          .get(userId, id);
      } else {
        job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
      }

      return { job, ok: true, status };
    }
  );

  // GET /api/v1/jobs/:id/application - Fetch recorded application submission snapshot
  app.get(
    '/api/v1/jobs/:id/application',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      rateLimit: { max: 60, timeWindow: '1 minute' },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;
      const { id } = request.params;
      const userId = request.user.id;
      if (!canAccessJob(userId, id) || !db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(id)) {
        return reply.code(404).send({ error: 'job not found' });
      }
      const application = getApplicationSubmission(db, { userId, jobId: id });
      return { ok: true, application };
    }
  );

  // POST /api/v1/jobs/:id/application - Confirm application submission & mark job applied
  app.post(
    '/api/v1/jobs/:id/application',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      rateLimit: { max: 30, timeWindow: '1 minute' },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      const userId = request.user.id;
      if (!canAccessJob(userId, id) || !db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      const body = request.body || {};
      let application;
      try {
        application = confirmApplicationSubmission(db, {
          userId,
          jobId: id,
          confirmedAt: body.confirmedAt,
          cvVersion: body.cvVersion,
          cvLabel: body.cvLabel,
          answers: body.answers,
          source: body.source,
          followUpAt: body.followUpAt,
          followUpNote: body.followUpNote,
          advanceFurthestStage,
        });
      } catch (err) {
        return reply
          .code(err?.statusCode || 400)
          .send({ error: err?.message || 'Invalid submission' });
      }

      let job;
      if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
        job = db
          .prepare(
            `SELECT
              j.id, j.title, j.company, j.location, j.url, j.source, j.posted_at, j.description, j.fingerprint, j.liveness,
              j.repost_status, j.repost_confidence,
              COALESCE(uj.fit_score, j.fit_score) as fit_score,
              COALESCE(uj.fit_notes, j.fit_notes) as fit_notes,
              COALESCE(uj.status, j.status) as status,
              COALESCE(uj.tailored_resume_id, j.tailored_resume_id) as tailored_resume_id,
              COALESCE(uj.created_at, j.created_at) as created_at,
              COALESCE(uj.updated_at, j.updated_at) as updated_at
            FROM user_jobs uj
            JOIN jobs j ON uj.job_id = j.id
            WHERE uj.user_id = ? AND j.id = ?`
          )
          .get(userId, id);
      } else {
        job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
      }
      if (job && application) job.application = application;

      return { ok: true, job, application };
    }
  );

  // PATCH /api/v1/jobs/:id/application - Correct confirmed date, CV version, answers or follow-up
  app.patch(
    '/api/v1/jobs/:id/application',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      rateLimit: { max: 30, timeWindow: '1 minute' },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      const userId = request.user.id;
      if (!canAccessJob(userId, id) || !db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      const body = request.body || {};
      try {
        const application = updateApplicationSubmission(db, {
          userId,
          jobId: id,
          patch: {
            confirmedAt: body.confirmedAt,
            cvVersion: body.cvVersion,
            cvLabel: body.cvLabel,
            answers: body.answers,
            followUpAt: body.followUpAt,
            followUpNote: body.followUpNote,
          },
        });
        return { ok: true, application };
      } catch (err) {
        return reply
          .code(err?.statusCode || 400)
          .send({ error: err?.message || 'Could not update application record' });
      }
    }
  );

  // DELETE /api/v1/jobs/:id - Delete a job from DB and its artifacts
  app.delete(
    '/api/v1/jobs/:id',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      const userId = request.user.id;

      if (!canAccessJob(userId, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
        db.prepare('DELETE FROM user_jobs WHERE job_id = ? AND user_id = ?').run(id, userId);
        return { ok: true, id, changes: 1 };
      }
      // Also remove from master jobs table
      const info = db.prepare('DELETE FROM jobs WHERE id = ?').run(id);

      return { ok: true, id, changes: info.changes };
    }
  );

  // POST /api/v1/jobs/:id/score & /api/v1/jobs/:id/rescore - Trigger fit re-scoring
  const handleScoreJob = async (request, reply) => {
    if (!checkRateLimit(request, reply, 30)) return;
    if (!authenticate(request, reply)) return;

    const { id } = request.params;
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
      return reply.code(400).send({ error: 'Invalid job ID format' });
    }
    const userId = String(request.user.id || 'dev-user');
    if (!/^[a-zA-Z0-9_-]+$/.test(userId)) {
      return reply.code(400).send({ error: 'Invalid user ID format' });
    }
    if (!canAccessJob(userId, id)) {
      return reply.code(404).send({ error: 'job not found' });
    }

    const jobRecord = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
    if (!jobRecord) {
      return reply.code(404).send({ error: 'job not found' });
    }
    if (!jobRecord.description || jobRecord.description.trim().length < 10) {
      return reply.code(400).send({
        error:
          'Job description is missing or too short. Cannot evaluate fit score without job content.',
      });
    }

    // Reset scoring state
    const now = Date.now();
    if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
      db.prepare(
        "UPDATE user_jobs SET fit_score = NULL, fit_notes = NULL, status = 'new', attempt_count = 0, updated_at = ? WHERE job_id = ? AND user_id = ?"
      ).run(now, id, userId);
    } else {
      db.prepare(
        "UPDATE jobs SET fit_score = NULL, fit_notes = NULL, status = 'new', attempt_count = 0, updated_at = ? WHERE id = ?"
      ).run(now, id);
    }

    // Trigger an immediate tick on the Python worker.
    const workerPort = process.env.TAILOR_PORT || 8081;
    const workerUrl = `http://127.0.0.1:${workerPort}/api/v1/worker/tick`;
    try {
      await safeFetch(workerUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      request.log?.warn?.(`Scorer tick trigger failed: ${e.message}`);
    }

    // Query fresh job state
    let job;
    if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
      job = db
        .prepare(
          `SELECT 
            j.id, j.title, j.company, j.location, j.url, j.source, j.posted_at, j.description, j.fingerprint, j.liveness,
            j.repost_status, j.repost_confidence,
            COALESCE(uj.fit_score, j.fit_score) as fit_score,
            COALESCE(uj.fit_notes, j.fit_notes) as fit_notes,
            COALESCE(uj.status, j.status) as status,
            COALESCE(uj.tailored_resume_id, j.tailored_resume_id) as tailored_resume_id,
            COALESCE(uj.created_at, j.created_at) as created_at,
            COALESCE(uj.updated_at, j.updated_at) as updated_at
          FROM user_jobs uj
          JOIN jobs j ON uj.job_id = j.id
          WHERE uj.user_id = ? AND j.id = ?`
        )
        .get(userId, id);
    } else {
      job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
    }

    return { ok: true, job };
  };

  app.post(
    '/api/v1/jobs/:id/score',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    handleScoreJob
  );

  app.post(
    '/api/v1/jobs/:id/rescore',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    handleScoreJob
  );

  // POST /api/v1/jobs/:id/tailor - Trigger manual tailor execution
  app.post(
    '/api/v1/jobs/:id/tailor',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
        return reply.code(400).send({ error: 'Invalid job ID format' });
      }
      const userId = String(request.user.id || 'dev-user');
      if (!/^[a-zA-Z0-9_-]+$/.test(userId)) {
        return reply.code(400).send({ error: 'Invalid user ID format' });
      }
      if (!canAccessJob(userId, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }
      const now = Date.now();
      const tailoredId = `tailored-${id}-${Date.now().toString(36)}`;

      // 1. Validate Job
      const jobRecord = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
      if (!jobRecord) {
        return reply.code(404).send({ error: 'Job not found' });
      }
      if (!jobRecord.description || jobRecord.description.trim().length < 10) {
        return reply.code(400).send({
          error:
            'Job description is missing or too short. Cannot tailor resume without job requirements.',
        });
      }

      // 2. Validate Master Resume
      let activeResume = null;
      const row = db
        .prepare(
          'SELECT resume_json FROM user_resumes WHERE user_id = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 1'
        )
        .get(userId);
      if (row?.resume_json) {
        try {
          activeResume = JSON.parse(row.resume_json);
        } catch {}
      }
      if (!activeResume) {
        return reply.code(400).send({
          error:
            'No active master resume found. Please upload one in Profile & Resume before tailoring.',
        });
      }

      // BYOK: a registered user may only tailor with their own key — never a
      // shared one. Key/model/base resolve as one credential unit so a tailor
      // key is never paired with the Default Gateway's base URL.
      const tailorLlm = resolveFeatureLlmConfig(db, 'tailor', { userId });
      const tailorKey = tailorLlm.apiKey;
      if (isRegisteredUser(db, userId) && !tailorKey) {
        return reply.code(400).send({
          error: 'No API key configured — go to Settings to add your LLM key.',
        });
      }

      // 3. Perform Tailoring & Artifact Persistence
      const safeUserId = userId;
      const safeJobId = id;
      const resolvedBase = resolve(artifactsDir);
      const jobDir = resolve(resolvedBase, safeUserId, safeJobId);
      if (!jobDir.startsWith(resolvedBase)) {
        return reply.code(400).send({ error: 'Invalid artifact path' });
      }
      mkdirSync(jobDir, { recursive: true });

      // Tailor resume content (align title / summary / skills if relevant)
      const tailoredResume = JSON.parse(JSON.stringify(activeResume));
      if (tailoredResume.basics && jobRecord.title) {
        tailoredResume.basics.label = jobRecord.title;
      }

      // Write resume.json
      writeFileSync(
        resolve(jobDir, 'resume.json'),
        JSON.stringify(tailoredResume, null, 2),
        'utf-8'
      );

      // Synthesize ATS plain text
      const plainTextLines = [
        `${tailoredResume.basics?.name || 'Applicant'} — ${tailoredResume.basics?.label || jobRecord.title}`,
        `Email: ${tailoredResume.basics?.email || ''} | Location: ${tailoredResume.basics?.location?.city || ''}`,
        '',
        'SUMMARY',
        tailoredResume.basics?.summary || `Targeting ${jobRecord.title} at ${jobRecord.company}.`,
        '',
        'EXPERIENCE',
        ...(Array.isArray(tailoredResume.work)
          ? tailoredResume.work.map(
              (w) =>
                `${w.position || ''} at ${w.name || w.company || ''} (${w.startDate || ''} - ${w.endDate || 'Present'})\n` +
                (Array.isArray(w.highlights) ? w.highlights.map((h) => `• ${h}`).join('\n') : '')
            )
          : []),
        '',
        'SKILLS',
        ...(Array.isArray(tailoredResume.skills)
          ? tailoredResume.skills.map((s) => `${s.name || ''}: ${(s.keywords || []).join(', ')}`)
          : []),
      ];
      const plainText = plainTextLines.join('\n');
      writeFileSync(resolve(jobDir, 'resume.txt'), plainText, 'utf-8');
      writeFileSync(resolve(jobDir, 'resume-text.txt'), plainText, 'utf-8');

      // Attempt internal resume-ops call for tailoring and PDF rendering
      const tailorPort = process.env.TAILOR_PORT || 8081;
      const resumeOpsUrl = `http://127.0.0.1:${tailorPort}`;
      let tailorSuccess = false;
      let tailorError = null;
      const tailorTheme =
        getEffectiveSetting(db, 'tailor_theme', process.env, userId) || 'jsonresume-theme-folio';
      const tailorPageMode =
        getEffectiveSetting(db, 'tailor_page_mode', process.env, userId) || 'single';
      const tailorTimeoutMs =
        (Number(getEffectiveSetting(db, 'tailor_timeout_seconds', process.env, userId)) || 900) *
        1000;
      const tailorModel = tailorLlm.model || 'openrouter/openrouter/free';
      const tailorBase = tailorLlm.apiBase || '';
      const tailorStyle = getEffectiveSetting(db, 'tailor_style', process.env, userId);
      const rawTailorInstructions =
        getEffectiveSetting(db, 'tailor_instructions', process.env, userId) || '';

      // Merge active candidate facts with custom instructions
      const activeFacts = userId ? getUserFacts(db, userId, { activeOnly: true }) : [];
      let tailorInstructions = rawTailorInstructions;
      if (activeFacts.length > 0) {
        const factsBlock = activeFacts
          .map((f) => `- [${f.category.toUpperCase()}] ${f.factText}`)
          .join('\n');
        const factsHeader =
          'CANDIDATE PRIVATE CONTEXT & NON-NEGOTIABLES (CONFIDENTIAL):\n' +
          'NOTE: These constraints guide tailoring and selection only. NEVER disclose, quote, or copy sensitive internal context (such as salary figures, private life circumstances, or internal negotiation notes) into employer-facing resume text.\n' +
          factsBlock;
        tailorInstructions = tailorInstructions
          ? `${tailorInstructions}\n\n${factsHeader}`
          : factsHeader;
      }
      const tailorPipelineMode =
        getEffectiveSetting(db, 'tailor_pipeline_mode', process.env, userId) || 'sequential';
      const tailorEnableFinalCheck = Boolean(
        getEffectiveSetting(db, 'tailor_enable_final_check', process.env, userId)
      );
      const tailorFinalCheckModel =
        getEffectiveSetting(db, 'tailor_final_check_model', process.env, userId) || '';

      const promptTemplates = {
        strategy_and_basics:
          getEffectiveSetting(db, 'tailor_prompt_strategy_and_basics', process.env, userId) ||
          undefined,
        work: getEffectiveSetting(db, 'tailor_prompt_work', process.env, userId) || undefined,
        projects:
          getEffectiveSetting(db, 'tailor_prompt_projects', process.env, userId) || undefined,
        qualifications:
          getEffectiveSetting(db, 'tailor_prompt_qualifications', process.env, userId) || undefined,
        monolithic:
          getEffectiveSetting(db, 'tailor_prompt_monolithic', process.env, userId) || undefined,
        final_check:
          getEffectiveSetting(db, 'tailor_prompt_final_check', process.env, userId) || undefined,
      };

      const traceConfig = getObservabilityTraceConfig(db, process.env);

      if (resumeOpsUrl) {
        try {
          const resp = await safeFetch(`${resumeOpsUrl.replace(/\/$/, '')}/api/v1/tailor`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(tailorTimeoutMs),
            redirect: 'error',
            body: JSON.stringify({
              job_description: jobRecord.description,
              resume: {
                ...tailoredResume,
                meta: {
                  ...(tailoredResume?.meta && typeof tailoredResume.meta === 'object'
                    ? tailoredResume.meta
                    : {}),
                  singlePage: tailorPageMode !== 'multi',
                  multiPage: tailorPageMode === 'multi',
                },
              },
              theme: tailorTheme,
              ...(tailorModel ? { model: tailorModel } : {}),
              ...(tailorKey ? { api_key: tailorKey } : {}),
              ...(tailorBase ? { api_base: tailorBase } : {}),
              ...(tailorStyle ? { style: tailorStyle } : {}),
              ...(tailorInstructions ? { custom_instructions: tailorInstructions } : {}),
              pipeline_mode: tailorPipelineMode,
              enable_final_check: tailorEnableFinalCheck,
              ...(tailorFinalCheckModel ? { final_check_model: tailorFinalCheckModel } : {}),
              prompt_templates: promptTemplates,
              ...(traceConfig ? { trace_config: traceConfig } : {}),
              trace_metadata: {
                user_id: userId,
                job_id: id,
                feature: 'tailor',
              },
            }),
          });

          if (resp.ok) {
            const data = await resp.json();
            if (data.pdf_base64) {
              writeFileSync(resolve(jobDir, 'resume.pdf'), Buffer.from(data.pdf_base64, 'base64'));
            }
            if (data.plain_text) {
              writeFileSync(resolve(jobDir, 'resume.txt'), data.plain_text, 'utf-8');
              writeFileSync(resolve(jobDir, 'resume-text.txt'), data.plain_text, 'utf-8');
            }
            if (data.resume) {
              writeFileSync(
                resolve(jobDir, 'resume.json'),
                JSON.stringify(data.resume, null, 2),
                'utf-8'
              );
              // Markdown is a secondary artifact: never fail tailoring if it cannot render.
              try {
                writeFileSync(
                  resolve(jobDir, 'resume.md'),
                  renderResumeMarkdown(data.resume),
                  'utf-8'
                );
              } catch (mdErr) {
                request.log?.warn?.(`resume.md render failed: ${mdErr.message}`);
              }
            }
            tailorSuccess = true;
          } else {
            const errBody = await resp.text().catch(() => '');
            tailorError = `resume-ops returned ${resp.status}: ${errBody}`;
            request.log?.error?.(tailorError);
          }
        } catch (err) {
          tailorError = `resume-ops tailor call error: ${err.message}`;
          request.log?.error?.(tailorError);
        }
      }

      if (!tailorSuccess) {
        // Clean up incomplete artifacts if any
        const statusToSet = 'failed';
        if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
          db.prepare(
            'UPDATE user_jobs SET status = ?, updated_at = ? WHERE job_id = ? AND user_id = ?'
          ).run(statusToSet, now, id, userId);
        } else {
          db.prepare('UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?').run(
            statusToSet,
            now,
            id
          );
        }
        return reply.code(502).send({
          error: tailorError || 'Failed to tailor resume via AI service',
          status: 'failed',
        });
      }

      // 4. Update Database on success
      if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
        const currentRow = db
          .prepare('SELECT furthest_stage FROM user_jobs WHERE job_id = ? AND user_id = ?')
          .get(id, userId);
        const nextFurthest = advanceFurthestStage(currentRow?.furthest_stage ?? null, 'tailored');
        db.prepare(
          'UPDATE user_jobs SET status = ?, tailored_resume_id = ?, furthest_stage = ?, updated_at = ? WHERE job_id = ? AND user_id = ?'
        ).run('tailored', tailoredId, nextFurthest, now, id, userId);
      } else {
        db.prepare(
          'UPDATE jobs SET status = ?, tailored_resume_id = ?, updated_at = ? WHERE id = ?'
        ).run('tailored', tailoredId, now, id);
      }

      let job;
      if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
        job = db
          .prepare(
            `SELECT 
            j.id, j.title, j.company, j.location, j.url, j.source, j.posted_at, j.description, j.fingerprint, j.liveness,
            j.repost_status, j.repost_confidence,
            COALESCE(uj.fit_score, j.fit_score) as fit_score,
            COALESCE(uj.fit_notes, j.fit_notes) as fit_notes,
            COALESCE(uj.status, j.status) as status,
            COALESCE(uj.tailored_resume_id, j.tailored_resume_id) as tailored_resume_id,
            COALESCE(uj.created_at, j.created_at) as created_at,
            COALESCE(uj.updated_at, j.updated_at) as updated_at
          FROM user_jobs uj
          JOIN jobs j ON uj.job_id = j.id
          WHERE uj.user_id = ? AND j.id = ?`
          )
          .get(userId, id);
      } else {
        job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
      }

      return { ok: true, job, tailored_resume_id: tailoredId };
    }
  );

  // --- COPILOT ROUTES ---

  function resolveCopilotConfig(userId) {
    const stopSlop =
      getEffectiveSetting(db, 'copilot_stop_slop_enabled', process.env, userId) ?? true;
    const constraints = getEffectiveSetting(db, 'copilot_constraints', process.env, userId) || '';
    const systemPrompt =
      getEffectiveSetting(db, 'copilot_system_prompt_template', process.env, userId) || '';
    const outreachPromptTemplate =
      getEffectiveSetting(db, 'copilot_outreach_prompt_template', process.env, userId) ||
      systemPrompt;
    const qaPromptTemplate =
      getEffectiveSetting(db, 'copilot_qa_prompt_template', process.env, userId) || systemPrompt;
    const coverLetterPromptTemplate =
      getEffectiveSetting(db, 'copilot_cover_letter_prompt_template', process.env, userId) ||
      systemPrompt;

    // Credentials (key/model/base) resolve as one unit. A copilot override
    // never inherits the Default Gateway's base URL, which may belong to a
    // different provider.
    const copilotLlm = resolveFeatureLlmConfig(db, 'copilot', { userId });
    let copilotModel = copilotLlm.model;
    let copilotKey = copilotLlm.apiKey;
    let copilotBase = copilotLlm.apiBase;

    if (!copilotModel) {
      copilotModel =
        getEffectiveSetting(db, 'default_llm_model', process.env, userId) ||
        getEffectiveSetting(db, 'tailor_model', process.env, userId) ||
        getEffectiveSetting(db, 'scorer_model', process.env, userId) ||
        'openrouter/openrouter/free';
    }

    let finalConstraints = constraints;
    const activeFacts = userId ? getUserFacts(db, userId, { activeOnly: true }) : [];
    if (activeFacts.length > 0) {
      const factsBlock = activeFacts
        .map((f) => `- [${f.category.toUpperCase()}] ${f.factText}`)
        .join('\n');
      const factsContext =
        'CANDIDATE FACTS & CONTEXT (CONFIDENTIAL):\n' +
        'NOTE: These constraints guide outreach tone, QA reasoning, and candidate alignment. NEVER leak or quote private non-negotiables or private compensation figures directly into recruiter messages or cover letters unless explicitly intended.\n' +
        factsBlock;
      finalConstraints = finalConstraints ? `${finalConstraints}\n\n${factsContext}` : factsContext;
    }

    return {
      model: copilotModel,
      apiKey: copilotKey,
      apiBase: copilotBase,
      stopSlop: Boolean(stopSlop),
      constraints: finalConstraints,
      systemPrompt,
      outreachPromptTemplate,
      qaPromptTemplate,
      coverLetterPromptTemplate,
    };
  }

  function getTailoredResumeArtifact(userId, jobId) {
    const safeUserId = String(userId).replace(/[^a-zA-Z0-9_-]/g, '');
    const safeJobId = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '');
    const resolvedBase = resolve(artifactsDir);
    const jobDir = resolve(resolvedBase, safeUserId, safeJobId);
    if (!jobDir.startsWith(resolvedBase + sep)) return null;

    const tailoredFile = resolve(jobDir, 'resume.json');
    if (!tailoredFile.startsWith(resolvedBase + sep)) return null;
    if (existsSync(tailoredFile)) {
      try {
        return JSON.parse(readFileSync(tailoredFile, 'utf-8'));
      } catch {
        return null;
      }
    }
    return null;
  }

  function getCopilotArtifacts(userId, jobId) {
    const safeUserId = String(userId).replace(/[^a-zA-Z0-9_-]/g, '');
    const safeJobId = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '');
    const resolvedBase = resolve(artifactsDir);
    const jobDir = resolve(resolvedBase, safeUserId, safeJobId);
    if (!jobDir.startsWith(resolvedBase + sep)) return null;

    const copilotFile = resolve(jobDir, 'copilot.json');
    if (!copilotFile.startsWith(resolvedBase + sep)) return null;
    if (!existsSync(copilotFile)) {
      return { outreach: null, qa_history: [], cover_letter: null };
    }
    try {
      return JSON.parse(readFileSync(copilotFile, 'utf-8'));
    } catch {
      return { outreach: null, qa_history: [], cover_letter: null };
    }
  }

  function saveCopilotArtifacts(userId, jobId, data) {
    const safeUserId = String(userId).replace(/[^a-zA-Z0-9_-]/g, '');
    const safeJobId = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '');
    const resolvedBase = resolve(artifactsDir);
    const jobDir = resolve(resolvedBase, safeUserId, safeJobId);
    if (!jobDir.startsWith(resolvedBase + sep)) return false;

    const copilotFile = resolve(jobDir, 'copilot.json');
    if (!copilotFile.startsWith(resolvedBase + sep)) return false;

    mkdirSync(jobDir, { recursive: true });
    writeFileSync(copilotFile, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  }

  // GET /api/v1/jobs/:id/copilot - Get saved copilot data for a job
  app.get(
    '/api/v1/jobs/:id/copilot',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      const userId = String(request.user.id || 'dev-user');
      if (!canAccessJob(userId, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      const data = getCopilotArtifacts(userId, id);
      return { ok: true, data };
    }
  );

  // POST /api/v1/jobs/:id/copilot/outreach - Generate recruiter outreach
  app.post(
    '/api/v1/jobs/:id/copilot/outreach',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 20,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 20)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      const userId = String(request.user.id || 'dev-user');
      if (!canAccessJob(userId, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      const jobRecord = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
      if (!jobRecord) return reply.code(404).send({ error: 'Job not found' });
      if (!jobRecord.description || jobRecord.description.trim().length < 10) {
        return reply.code(400).send({ error: 'Job description is missing or too short.' });
      }

      const activeResumeRecord = getActiveResume(db, userId);
      const activeResume = activeResumeRecord?.resume;
      if (!activeResume) {
        return reply.code(400).send({
          error:
            'No active master resume found. Please upload one in Profile & Resume before using Copilot.',
        });
      }

      const cfg = resolveCopilotConfig(userId);
      if (isRegisteredUser(db, userId) && !cfg.apiKey) {
        return reply.code(400).send({
          error: 'No API key configured — go to Settings to add your LLM key.',
        });
      }

      // Check for tailored resume artifact
      const tailoredResume = getTailoredResumeArtifact(userId, id);

      const persona = request.body?.persona || 'recruiter';
      const tailorPort = process.env.TAILOR_PORT || 8081;
      const resumeOpsUrl = `http://127.0.0.1:${tailorPort}`;

      try {
        const resp = await safeFetch(`${resumeOpsUrl.replace(/\/$/, '')}/api/v1/copilot/outreach`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(60000),
          redirect: 'error',
          body: JSON.stringify({
            resume: activeResume,
            tailored_resume: tailoredResume,
            job_description: jobRecord.description,
            job_title: jobRecord.title,
            company: jobRecord.company,
            persona,
            ...(cfg.model ? { model: cfg.model } : {}),
            ...(cfg.apiKey ? { api_key: cfg.apiKey } : {}),
            ...(cfg.apiBase ? { api_base: cfg.apiBase } : {}),
            ...(cfg.constraints ? { constraints: cfg.constraints } : {}),
            stop_slop: cfg.stopSlop,
            ...(cfg.outreachPromptTemplate
              ? { system_prompt_template: cfg.outreachPromptTemplate }
              : {}),
          }),
        });

        if (!resp.ok) {
          const errBody = await resp.text().catch(() => '');
          return reply.code(502).send({ error: `Copilot error (${resp.status}): ${errBody}` });
        }

        const data = await resp.json();
        const current = getCopilotArtifacts(userId, id);
        current.outreach = data;
        saveCopilotArtifacts(userId, id, current);

        return { ok: true, outreach: data };
      } catch (err) {
        request.log?.error?.(err);
        return reply.code(502).send({ error: err.message || 'Copilot outreach generation failed' });
      }
    }
  );

  // Ephemeral extension drafts must never enter dashboard QA history.
  app.post(
    '/api/v1/jobs/:id/copilot/screening',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      rateLimit: { max: 20, timeWindow: '1 minute' },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 20) || !authenticate(request, reply)) return;
      const { id } = request.params;
      const userId = request.user.id;
      const question = request.body?.question;
      if (typeof question !== 'string' || !question.trim() || question.length >= 160)
        return reply.code(400).send({ error: 'A complete screening question is required.' });
      // Keep access and status consistent with GET /jobs, including single-user installs.
      const job =
        userId === 'legacy-admin' || userId === 'dev-user'
          ? db.prepare('SELECT title, company, url, status FROM jobs WHERE id = ?').get(id)
          : db
              .prepare(
                `SELECT j.title, j.company, j.url, u.status FROM jobs j
          JOIN user_jobs u ON j.id = u.job_id WHERE j.id = ? AND u.user_id = ?`
              )
              .get(id, userId);
      if (!job) return reply.code(404).send({ error: 'Job not found' });
      if (job.status === 'applied' || job.url !== request.body.jobUrl)
        return reply.code(409).send({ error: 'Review the tracked job again.' });
      const facts = screeningFacts(getActiveResume(db, userId)?.resume);
      if (!facts.length) return { answer: null };
      const cfg = resolveCopilotConfig(userId);
      if (isRegisteredUser(db, userId) && !cfg.apiKey)
        return reply.code(400).send({ error: 'Configure Copilot first.' });
      try {
        const port = process.env.TAILOR_PORT || 8081;
        const response = await safeFetch(`http://127.0.0.1:${port}/api/v1/copilot/qa`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(60000),
          redirect: 'error',
          body: JSON.stringify(screeningPayload(question, job, facts, cfg)),
        });
        if (response.ok) return { answer: screeningAnswer(facts, await response.json()) };
      } catch (error) {
        request.log.warn({ name: error.name }, 'Screening draft unavailable');
      }
      return reply.code(502).send({ error: 'Screening draft unavailable.' });
    }
  );

  // POST /api/v1/jobs/:id/copilot/qa - Answer screening question
  app.post(
    '/api/v1/jobs/:id/copilot/qa',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 20,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 20)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      const question = String(request.body?.question || '').trim();
      if (!question) {
        return reply.code(400).send({ error: 'Question is required' });
      }

      const userId = String(request.user.id || 'dev-user');
      if (!canAccessJob(userId, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      const jobRecord = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
      if (!jobRecord) return reply.code(404).send({ error: 'Job not found' });
      if (!jobRecord.description || !jobRecord.description.trim()) {
        return reply.code(400).send({ error: 'Job description is missing.' });
      }

      const activeResumeRecord = getActiveResume(db, userId);
      const activeResume = activeResumeRecord?.resume;
      if (!activeResume) {
        return reply.code(400).send({
          error:
            'No active master resume found. Please upload one in Profile & Resume before using Copilot.',
        });
      }

      const cfg = resolveCopilotConfig(userId);
      if (isRegisteredUser(db, userId) && !cfg.apiKey) {
        return reply.code(400).send({
          error: 'No API key configured — go to Settings to add your LLM key.',
        });
      }

      const tailoredResume = getTailoredResumeArtifact(userId, id);
      const tailorPort = process.env.TAILOR_PORT || 8081;
      const resumeOpsUrl = `http://127.0.0.1:${tailorPort}`;

      try {
        const resp = await safeFetch(`${resumeOpsUrl.replace(/\/$/, '')}/api/v1/copilot/qa`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(60000),
          redirect: 'error',
          body: JSON.stringify({
            question,
            resume: activeResume,
            tailored_resume: tailoredResume,
            job_description: jobRecord.description,
            job_title: jobRecord.title,
            company: jobRecord.company,
            ...(cfg.model ? { model: cfg.model } : {}),
            ...(cfg.apiKey ? { api_key: cfg.apiKey } : {}),
            ...(cfg.apiBase ? { api_base: cfg.apiBase } : {}),
            ...(cfg.constraints ? { constraints: cfg.constraints } : {}),
            stop_slop: cfg.stopSlop,
            ...(cfg.qaPromptTemplate ? { system_prompt_template: cfg.qaPromptTemplate } : {}),
          }),
        });

        if (!resp.ok) {
          const errBody = await resp.text().catch(() => '');
          return reply.code(502).send({ error: `Copilot error (${resp.status}): ${errBody}` });
        }

        const data = await resp.json();
        const current = getCopilotArtifacts(userId, id);
        if (!Array.isArray(current.qa_history)) current.qa_history = [];
        const qaItem = {
          id: randomUUID(),
          question: data.question,
          answer: data.answer,
          situation: data.situation,
          task: data.task,
          action: data.action,
          result: data.result,
          knockout_warning: data.knockout_warning || null,
          validation_warning: data.validation_warning || null,
          created_at: Date.now(),
        };
        current.qa_history.unshift(qaItem);
        saveCopilotArtifacts(userId, id, current);

        return { ok: true, qa: qaItem, qa_history: current.qa_history };
      } catch (err) {
        request.log?.error?.(err);
        return reply.code(502).send({ error: err.message || 'Copilot QA generation failed' });
      }
    }
  );

  // PUT /api/v1/jobs/:id/copilot/qa/:qaId - Edit a QA answer
  app.put(
    '/api/v1/jobs/:id/copilot/qa/:qaId',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;

      const { id, qaId } = request.params;
      const answer = typeof request.body?.answer === 'string' ? request.body.answer.trim() : null;
      if (answer === null) {
        return reply.code(400).send({ error: 'Answer is required' });
      }

      const userId = String(request.user.id || 'dev-user');
      if (!canAccessJob(userId, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      const current = getCopilotArtifacts(userId, id);
      if (!Array.isArray(current.qa_history)) current.qa_history = [];
      const item = current.qa_history.find((q) => q.id === qaId);
      if (!item) {
        return reply.code(404).send({ error: 'QA item not found' });
      }

      item.answer = answer;
      item.user_edited = true;
      item.updated_at = Date.now();
      saveCopilotArtifacts(userId, id, current);

      return { ok: true, qa: item, qa_history: current.qa_history };
    }
  );

  // DELETE /api/v1/jobs/:id/copilot/qa/:qaId - Delete a QA item
  app.delete(
    '/api/v1/jobs/:id/copilot/qa/:qaId',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;

      const { id, qaId } = request.params;
      const userId = String(request.user.id || 'dev-user');
      if (!canAccessJob(userId, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      const current = getCopilotArtifacts(userId, id);
      if (!Array.isArray(current.qa_history)) current.qa_history = [];
      const prevLen = current.qa_history.length;
      current.qa_history = current.qa_history.filter((q) => q.id !== qaId);
      if (current.qa_history.length === prevLen) {
        return reply.code(404).send({ error: 'QA item not found' });
      }

      saveCopilotArtifacts(userId, id, current);
      return { ok: true, qa_history: current.qa_history };
    }
  );

  // POST /api/v1/jobs/:id/copilot/cover-letter - Generate cover letter
  app.post(
    '/api/v1/jobs/:id/copilot/cover-letter',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 20,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 20)) return;
      if (!authenticate(request, reply)) return;

      const { id } = request.params;
      const userId = String(request.user.id || 'dev-user');
      if (!canAccessJob(userId, id)) {
        return reply.code(404).send({ error: 'job not found' });
      }

      const jobRecord = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
      if (!jobRecord) return reply.code(404).send({ error: 'Job not found' });
      if (!jobRecord.description || jobRecord.description.trim().length < 10) {
        return reply.code(400).send({ error: 'Job description is missing or too short.' });
      }

      const activeResumeRecord = getActiveResume(db, userId);
      const activeResume = activeResumeRecord?.resume;
      if (!activeResume) {
        return reply.code(400).send({
          error:
            'No active master resume found. Please upload one in Profile & Resume before using Copilot.',
        });
      }

      const cfg = resolveCopilotConfig(userId);
      if (isRegisteredUser(db, userId) && !cfg.apiKey) {
        return reply.code(400).send({
          error: 'No API key configured — go to Settings to add your LLM key.',
        });
      }

      const tailoredResume = getTailoredResumeArtifact(userId, id);
      const tailorPort = process.env.TAILOR_PORT || 8081;
      const resumeOpsUrl = `http://127.0.0.1:${tailorPort}`;

      try {
        const resp = await safeFetch(
          `${resumeOpsUrl.replace(/\/$/, '')}/api/v1/copilot/cover-letter`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(60000),
            redirect: 'error',
            body: JSON.stringify({
              resume: activeResume,
              tailored_resume: tailoredResume,
              job_description: jobRecord.description,
              job_title: jobRecord.title,
              company: jobRecord.company,
              ...(cfg.model ? { model: cfg.model } : {}),
              ...(cfg.apiKey ? { api_key: cfg.apiKey } : {}),
              ...(cfg.apiBase ? { api_base: cfg.apiBase } : {}),
              ...(cfg.constraints ? { constraints: cfg.constraints } : {}),
              stop_slop: cfg.stopSlop,
              ...(cfg.coverLetterPromptTemplate
                ? { system_prompt_template: cfg.coverLetterPromptTemplate }
                : {}),
            }),
          }
        );

        if (!resp.ok) {
          const errBody = await resp.text().catch(() => '');
          return reply.code(502).send({ error: `Copilot error (${resp.status}): ${errBody}` });
        }

        const data = await resp.json();
        const current = getCopilotArtifacts(userId, id);
        current.cover_letter = data;
        saveCopilotArtifacts(userId, id, current);

        return { ok: true, cover_letter: data };
      } catch (err) {
        request.log?.error?.(err);
        return reply
          .code(502)
          .send({ error: err.message || 'Copilot cover letter generation failed' });
      }
    }
  );

  // POST /api/v1/copilot/adhoc - Ad-hoc copilot generation (used by extension or unsaved jobs)
  app.post(
    '/api/v1/copilot/adhoc',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 20,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 20)) return;
      if (!authenticate(request, reply)) return;

      const userId = String(request.user.id || 'dev-user');
      const activeResumeRecord = getActiveResume(db, userId);
      const activeResume = activeResumeRecord?.resume;
      if (!activeResume) {
        return reply.code(400).send({
          error:
            'No active master resume found. Please upload one in Profile & Resume before using Copilot.',
        });
      }

      const cfg = resolveCopilotConfig(userId);
      if (isRegisteredUser(db, userId) && !cfg.apiKey) {
        return reply.code(400).send({
          error: 'No API key configured — go to Settings to add your LLM key.',
        });
      }

      const {
        type = 'outreach',
        job_description = '',
        job_title = '',
        company = '',
        question = '',
        persona = 'recruiter',
      } = request.body || {};

      if (!job_description && !question) {
        return reply.code(400).send({ error: 'Job description or question is required' });
      }

      const tailorPort = process.env.TAILOR_PORT || 8081;
      const resumeOpsUrl = `http://127.0.0.1:${tailorPort}`;

      const endpoint =
        type === 'qa'
          ? '/api/v1/copilot/qa'
          : type === 'cover-letter'
            ? '/api/v1/copilot/cover-letter'
            : '/api/v1/copilot/outreach';

      try {
        const resp = await safeFetch(`${resumeOpsUrl.replace(/\/$/, '')}${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(60000),
          redirect: 'error',
          body: JSON.stringify({
            question,
            resume: activeResume,
            job_description,
            job_title,
            company,
            persona,
            ...(cfg.model ? { model: cfg.model } : {}),
            ...(cfg.apiKey ? { api_key: cfg.apiKey } : {}),
            ...(cfg.apiBase ? { api_base: cfg.apiBase } : {}),
            ...(cfg.constraints ? { constraints: cfg.constraints } : {}),
            stop_slop: cfg.stopSlop,
            ...(endpoint === '/api/v1/copilot/outreach'
              ? cfg.outreachPromptTemplate
                ? { system_prompt_template: cfg.outreachPromptTemplate }
                : {}
              : endpoint === '/api/v1/copilot/qa'
                ? cfg.qaPromptTemplate
                  ? { system_prompt_template: cfg.qaPromptTemplate }
                  : {}
                : cfg.coverLetterPromptTemplate
                  ? { system_prompt_template: cfg.coverLetterPromptTemplate }
                  : {}),
          }),
        });

        if (!resp.ok) {
          const errBody = await resp.text().catch(() => '');
          return reply.code(502).send({ error: `Copilot error (${resp.status}): ${errBody}` });
        }

        const data = await resp.json();
        return { ok: true, data };
      } catch (err) {
        request.log?.error?.(err);
        return reply.code(502).send({ error: err.message || 'Ad-hoc copilot generation failed' });
      }
    }
  );

  // GET /api/v1/export/tailored-jobs - Jobs with a completed tailored resume for this user
  app.get(
    '/api/v1/export/tailored-jobs',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 30)) return;
      if (!authenticate(request, reply)) return;

      const userId = String(request.user.id || 'dev-user');
      return reply.send({ jobs: getTailoredJobs(db, userId) });
    }
  );

  // GET /api/v1/export - Download user-owned data in standard formats
  app.get(
    '/api/v1/export',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 10,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 10)) return;
      if (!authenticate(request, reply)) return;

      const userId = String(request.user.id || 'dev-user');
      const format = String(request.query?.format || '').toLowerCase();
      const dateStamp = new Date().toISOString().slice(0, 10);

      // 1. CSV job search history
      if (format === 'csv') {
        const csv = jobsToCsv(getExportJobs(db, userId));
        reply.header(
          'Content-Disposition',
          `attachment; filename="jobfoundry-jobs-${dateStamp}.csv"`
        );
        reply.type('text/csv; charset=utf-8');
        return reply.send(csv);
      }

      // 2. JSON Resume standard (master profile, or a tailored variant via ?job_id=)
      if (format === 'json-resume') {
        const jobId = request.query?.job_id ? String(request.query.job_id) : null;
        if (jobId && !/^[a-zA-Z0-9_-]+$/.test(jobId)) {
          return reply.code(400).send({ error: 'Invalid job ID format' });
        }
        if (jobId && !canAccessJob(userId, jobId)) {
          return reply.code(404).send({ error: 'job not found' });
        }

        const resume = jobId
          ? getTailoredResume(artifactsDir, userId, jobId)
          : getMasterResume(db, userId);
        if (!resume) {
          return reply.code(404).send({
            error: jobId ? 'No tailored resume found for this job' : 'No master resume found',
          });
        }

        try {
          validateResumeJson(resume);
        } catch (err) {
          return reply.code(422).send({
            error: 'Resume does not conform to the JSON Resume v1.0.0 schema',
            details: err.message,
          });
        }

        const filename = jobId ? `json-resume-${jobId}.json` : 'json-resume.json';
        reply.header('Content-Disposition', `attachment; filename="${filename}"`);
        reply.type('application/json; charset=utf-8');
        return reply.send(JSON.stringify(resume, null, 2));
      }

      // 3. Full archive: database records, master resume, tailored resumes, and artifacts
      if (format === 'archive') {
        try {
          const archive = await buildExportArchive({ db, userId, artifactsDir });
          reply.header('Content-Disposition', `attachment; filename="${archive.filename}"`);
          reply.type('application/zip');
          return reply.send(archive.buffer);
        } catch (err) {
          if (err instanceof ExportBusyError) {
            return reply.code(429).send({ error: err.message, details: err.details });
          }
          if (err instanceof ExportLimitError) {
            return reply.code(413).send({ error: err.message, details: err.details });
          }
          request.log?.error?.(err);
          return reply.code(500).send({ error: 'Failed to build export archive' });
        }
      }

      return reply.code(400).send({
        error: "Unsupported format. Use 'json-resume', 'csv', or 'archive'.",
      });
    }
  );

  // GET /api/v1/jobs/:id/artifacts/:filename - Serve artifact file
  app.get(
    '/api/v1/jobs/:id/artifacts/:filename',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;

      const { id, filename } = request.params;
      if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
        return reply.code(400).send({ error: 'Invalid job ID format' });
      }
      const userId = String(request.user.id || 'dev-user');
      if (!/^[a-zA-Z0-9_-]+$/.test(userId)) {
        return reply.code(400).send({ error: 'Invalid user ID format' });
      }
      if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(filename)) {
        return reply.code(400).send({ error: 'Invalid artifact filename' });
      }
      const safeFilename = filename;
      const resolvedBase = resolve(artifactsDir);
      const filePath = resolve(resolvedBase, userId, id, safeFilename);

      const relativePath = relative(resolvedBase, filePath);
      if (
        !relativePath ||
        relativePath.startsWith('..') ||
        isAbsolute(relativePath) ||
        !existsSync(filePath) ||
        !statSync(filePath).isFile()
      ) {
        return reply.code(404).send({ error: 'artifact not found' });
      }

      const content = readFileSync(filePath);
      if (safeFilename.endsWith('.pdf')) {
        reply.type('application/pdf');
      } else if (safeFilename.endsWith('.json')) {
        reply.type('application/json');
      } else if (safeFilename.endsWith('.txt')) {
        reply.type('text/plain; charset=utf-8');
      }
      return reply.send(content);
    }
  );

  // GET /api/v1/pipeline/stats - Aggregate stats for the pipeline view
  app.get(
    '/api/v1/pipeline/stats',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;
      const userId = request.user?.id;

      if (userId && userId !== 'legacy-admin' && userId !== 'dev-user') {
        const total = db
          .prepare('SELECT COUNT(*) as n FROM user_jobs WHERE user_id = ?')
          .get(userId).n;
        const unscored = db
          .prepare('SELECT COUNT(*) as n FROM user_jobs WHERE user_id = ? AND fit_score IS NULL')
          .get(userId).n;
        const scored = db
          .prepare(
            'SELECT COUNT(*) as n FROM user_jobs WHERE user_id = ? AND fit_score IS NOT NULL'
          )
          .get(userId).n;
        const tailored = db
          .prepare("SELECT COUNT(*) as n FROM user_jobs WHERE user_id = ? AND status = 'tailored'")
          .get(userId).n;
        const failed = db
          .prepare(
            "SELECT COUNT(*) as n FROM user_jobs WHERE user_id = ? AND status IN ('score_failed', 'tailor_failed', 'failed', 'error')"
          )
          .get(userId).n;

        return {
          ok: true,
          stats: {
            total,
            unscored,
            scored,
            tailored,
            failed,
          },
        };
      }

      const total = db.prepare('SELECT COUNT(*) as n FROM jobs').get().n;
      const unscored = db.prepare('SELECT COUNT(*) as n FROM jobs WHERE fit_score IS NULL').get().n;
      const scored = db
        .prepare('SELECT COUNT(*) as n FROM jobs WHERE fit_score IS NOT NULL')
        .get().n;
      const tailored = db
        .prepare("SELECT COUNT(*) as n FROM jobs WHERE status = 'tailored'")
        .get().n;
      const failed = db
        .prepare(
          "SELECT COUNT(*) as n FROM jobs WHERE status IN ('failed', 'error', 'tailor_failed')"
        )
        .get().n;

      return {
        ok: true,
        stats: {
          total,
          unscored,
          scored,
          tailored,
          failed,
        },
      };
    }
  );

  // GET /api/v1/analytics/funnel - Conversion funnel with Sankey stopped-breakdown (Issue #152)
  const funnelHandler = async (request, reply) => {
    if (!checkRateLimit(request, reply, 60)) return;
    if (!authenticate(request, reply)) return;
    const userId = request.user?.id;
    const isMultiTenant = Boolean(userId && userId !== 'legacy-admin' && userId !== 'dev-user');

    const rows = isMultiTenant
      ? db
          .prepare(
            'SELECT status, tailored_resume_id, furthest_stage FROM user_jobs WHERE user_id = ?'
          )
          .all(userId)
      : db.prepare('SELECT status, tailored_resume_id FROM jobs').all();

    const total = rows.length;
    const byStatus = {};

    // Counts for each stage (how many reached it)
    let tailoredCount = 0;
    let appliedCount = 0;
    let interviewCount = 0;
    let offerCount = 0;

    // Stopped breakdown per stage: how many ended at that stage and why
    // Keys: open | auto_rejected | invalid | rejected | archived | error
    const stopped = {
      captured: { open: 0, auto_rejected: 0, invalid: 0, error: 0, archived: 0 },
      tailored: { open: 0, error: 0, archived: 0 },
      applied: { open: 0, rejected: 0, archived: 0 },
      interview: { open: 0, rejected: 0, archived: 0 },
      offer: { open: 0, rejected: 0, archived: 0 },
    };

    for (const row of rows) {
      const status = row.status || 'new';
      byStatus[status] = (byStatus[status] || 0) + 1;

      const hasTailored =
        Boolean(row.tailored_resume_id) ||
        ['tailored', 'applied', 'interview', 'offer'].includes(status);

      // For multi-tenant rows we have furthest_stage; for legacy jobs table we derive it.
      const furthest = isMultiTenant
        ? (row.furthest_stage ?? statusToStage(status))
        : statusToStage(status);

      if (isMultiTenant) {
        const rank = furthest ? (STAGE_RANK[furthest] ?? -1) : -1;
        if (rank >= STAGE_RANK.tailored || hasTailored) tailoredCount++;
        if (rank >= STAGE_RANK.applied || (status === 'rejected' && hasTailored && rank === -1))
          appliedCount++;
        if (rank >= STAGE_RANK.interview) interviewCount++;
        if (rank >= STAGE_RANK.offer) offerCount++;
      } else {
        if (hasTailored) tailoredCount++;
        if (
          ['applied', 'interview', 'offer'].includes(status) ||
          (status === 'rejected' && hasTailored)
        )
          appliedCount++;
        if (['interview', 'offer'].includes(status)) interviewCount++;
        if (status === 'offer') offerCount++;
      }

      switch (status) {
        // --- Captured stage exits ---
        case 'new':
        case 'saved':
          stopped.captured.open++;
          break;
        case 'rejected_by_score':
          stopped.captured.auto_rejected++;
          break;
        case 'invalid_job':
          stopped.captured.invalid++;
          break;
        case 'score_failed':
        case 'error':
          stopped.captured.error++;
          break;

        // --- Tailored stage exits ---
        case 'tailored':
          stopped.tailored.open++;
          break;
        case 'tailor_failed':
        case 'failed':
          stopped.tailored.error++;
          break;

        // --- Applied stage exits ---
        case 'applied':
          stopped.applied.open++;
          break;

        // --- Interview stage exits ---
        case 'interview':
          stopped.interview.open++;
          break;

        // --- Offer ---
        case 'offer':
          stopped.offer.open++;
          break;

        // --- Ambiguous terminal statuses: use furthest_stage to place them ---
        case 'rejected':
          if (furthest === 'offer') stopped.offer.rejected++;
          else if (furthest === 'interview') stopped.interview.rejected++;
          else stopped.applied.rejected++;
          break;
        case 'archived':
          if (furthest === 'offer') stopped.offer.archived++;
          else if (furthest === 'interview') stopped.interview.archived++;
          else if (furthest === 'applied') stopped.applied.archived++;
          else if (furthest === 'tailored') stopped.tailored.archived++;
          else if (furthest === 'captured') stopped.captured.archived++;
          else stopped.captured.open++;
          break;

        default:
          stopped.captured.open++;
      }
    }

    const calcRate = (num, denom) => (denom > 0 ? Math.round((num / denom) * 1000) / 10 : 0);

    const stages = [
      {
        id: 'captured',
        label: 'Captured',
        count: total,
        conversionRate: total > 0 ? 100 : 0,
        stopped: stopped.captured,
      },
      {
        id: 'tailored',
        label: 'Tailored',
        count: tailoredCount,
        conversionRate: calcRate(tailoredCount, total),
        stopped: stopped.tailored,
      },
      {
        id: 'applied',
        label: 'Applied',
        count: appliedCount,
        conversionRate: calcRate(appliedCount, tailoredCount),
        stopped: stopped.applied,
      },
      {
        id: 'interview',
        label: 'Interview',
        count: interviewCount,
        conversionRate: calcRate(interviewCount, appliedCount),
        stopped: stopped.interview,
      },
      {
        id: 'offer',
        label: 'Offer',
        count: offerCount,
        conversionRate: calcRate(offerCount, interviewCount),
        stopped: stopped.offer,
      },
    ];

    return {
      ok: true,
      funnel: {
        total,
        stages,
        by_status: byStatus,
      },
    };
  };

  app.get(
    '/api/v1/analytics/funnel',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    funnelHandler
  );

  app.get(
    '/api/v1/pipeline/funnel',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    funnelHandler
  );

  // GET /api/v1/pipeline/jobs - Live job queue for pipeline inspection
  app.get(
    '/api/v1/pipeline/jobs',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
        },
      },
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
      },
    },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, 60)) return;
      if (!authenticate(request, reply)) return;
      const userId = request.user?.id;
      const { sort_by = 'updated_at', order = 'desc', limit = 100 } = request.query || {};
      const requestedLimit = Number(limit);
      const safeLimit =
        Number.isSafeInteger(requestedLimit) && requestedLimit > 0
          ? Math.min(requestedLimit, 100)
          : 100;

      const isMultiTenant = Boolean(userId && userId !== 'legacy-admin' && userId !== 'dev-user');
      const sortDirection = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

      let orderClause = isMultiTenant
        ? `ORDER BY uj.updated_at ${sortDirection}`
        : `ORDER BY updated_at ${sortDirection}`;
      if (sort_by === 'fit_score') {
        orderClause = isMultiTenant
          ? `ORDER BY (uj.fit_score IS NULL), uj.fit_score ${sortDirection}`
          : `ORDER BY (fit_score IS NULL), fit_score ${sortDirection}`;
      } else if (sort_by === 'title') {
        orderClause = isMultiTenant
          ? `ORDER BY j.title COLLATE NOCASE ${sortDirection}`
          : `ORDER BY title COLLATE NOCASE ${sortDirection}`;
      } else if (sort_by === 'company') {
        orderClause = isMultiTenant
          ? `ORDER BY j.company COLLATE NOCASE ${sortDirection}`
          : `ORDER BY company COLLATE NOCASE ${sortDirection}`;
      } else if (sort_by === 'source') {
        orderClause = isMultiTenant
          ? `ORDER BY j.source COLLATE NOCASE ${sortDirection}`
          : `ORDER BY source COLLATE NOCASE ${sortDirection}`;
      } else if (sort_by === 'status') {
        orderClause = isMultiTenant
          ? `ORDER BY uj.status ${sortDirection}`
          : `ORDER BY status ${sortDirection}`;
      } else if (sort_by === 'has_description') {
        orderClause = `ORDER BY has_description ${sortDirection}`;
      } else if (sort_by === 'created_at') {
        orderClause = isMultiTenant
          ? `ORDER BY uj.created_at ${sortDirection}`
          : `ORDER BY created_at ${sortDirection}`;
      }

      let rows;
      if (isMultiTenant) {
        rows = db
          .prepare(
            `SELECT uj.id, j.id as job_id, j.title, j.company, j.source, j.location, uj.status, uj.fit_score,
                  j.description IS NOT NULL AND LENGTH(j.description) > 10 as has_description,
                  uj.created_at, uj.updated_at
           FROM user_jobs uj
           JOIN jobs j ON uj.job_id = j.id
           WHERE uj.user_id = ?
           ${orderClause} LIMIT ?`
          )
          .all(userId, safeLimit);
      } else {
        rows = db
          .prepare(
            `SELECT id, id as job_id, title, company, source, location, status, fit_score,
                  description IS NOT NULL AND LENGTH(description) > 10 as has_description,
                  created_at, updated_at
           FROM jobs ${orderClause} LIMIT ?`
          )
          .all(safeLimit);
      }

      return { ok: true, jobs: rows };
    }
  );

  if (staticDir && existsSync(staticDir)) {
    const mimeTypes = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.mjs': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
      '.ttf': 'font/ttf',
    };

    const resolvedStatic = resolve(staticDir);

    app.setNotFoundHandler(async (request, reply) => {
      // If it's an API request or healthcheck, return 404 JSON
      if (request.url.startsWith('/api/') || request.url.startsWith('/health')) {
        return reply.status(404).send({ error: 'not_found', message: 'Route not found' });
      }

      const cleanUrl = request.url.split('?')[0];
      const targetPath = resolve(resolvedStatic, cleanUrl === '/' ? 'index.html' : '.' + cleanUrl);

      // Security check: ensure targetPath is within resolvedStatic
      if (targetPath.startsWith(resolvedStatic)) {
        if (existsSync(targetPath) && statSync(targetPath).isFile()) {
          const ext = extname(targetPath).toLowerCase();
          const contentType = mimeTypes[ext] || 'application/octet-stream';
          reply.header('Content-Type', contentType);
          return reply.send(createReadStream(targetPath));
        }
      }

      // SPA fallback: return index.html for client-side routing
      const indexPath = resolve(resolvedStatic, 'index.html');
      if (existsSync(indexPath)) {
        reply.header('Content-Type', 'text/html; charset=utf-8');
        return reply.send(createReadStream(indexPath));
      }

      return reply.status(404).send({ error: 'not_found', message: 'Page not found' });
    });
  }

  return app;
}
