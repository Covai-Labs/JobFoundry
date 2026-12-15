import { readFileSync } from 'node:fs';
import { analyzeRepost, normalizeCompany } from '../jobs/detect-reposts.mjs';
import { initConnectionsStore } from '../settings/connections-store.mjs';
import { seedSystemSettingsFromEnv } from '../settings/settings.mjs';

const SCHEMA_SQL = new URL('./schema.sql', import.meta.url);

export function backfillReposts(db) {
  let threshold = 45;
  try {
    const row = db
      .prepare("SELECT value FROM system_settings WHERE key = 'repost_threshold_days'")
      .get();
    if (row?.value) {
      const parsed = Number(row.value);
      if (!Number.isNaN(parsed) && parsed > 0) threshold = parsed;
    }
  } catch {}

  const rows = db
    .prepare(
      'SELECT id, title, company, posted_at, created_at, url FROM jobs WHERE repost_status IS NULL'
    )
    .all();
  if (!rows || rows.length === 0) return 0;

  const updateStmt = db.prepare(
    'UPDATE jobs SET repost_status = ?, repost_confidence = ? WHERE id = ?'
  );

  db.transaction(() => {
    for (const job of rows) {
      const normComp = normalizeCompany(job.company);
      const candidates = normComp
        ? db
            .prepare(
              'SELECT id, title, company, posted_at, created_at, url FROM jobs WHERE id != ? AND (company LIKE ? OR company = ? COLLATE NOCASE)'
            )
            .all(job.id, `${normComp}%`, job.company)
        : db
            .prepare(
              'SELECT id, title, company, posted_at, created_at, url FROM jobs WHERE id != ? AND company = ? COLLATE NOCASE'
            )
            .all(job.id, job.company);

      const history = normComp
        ? candidates.filter((c) => normalizeCompany(c.company) === normComp)
        : candidates;

      const analysis = analyzeRepost(job, history, { repostThresholdDays: threshold });
      updateStmt.run(JSON.stringify(analysis), analysis.confidence || 'none', job.id);
    }
  })();

  return rows.length;
}

export function migrate(db, env = process.env) {
  const sql = readFileSync(SCHEMA_SQL, 'utf8');
  db.exec(sql);
  try {
    db.exec('ALTER TABLE jobs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0');
  } catch {}
  try {
    db.exec('ALTER TABLE user_jobs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0');
  } catch {}
  try {
    db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
  } catch (err) {
    if (!String(err?.message || err).includes('duplicate column name')) throw err;
  }
  try {
    db.exec('ALTER TABLE jobs ADD COLUMN repost_status TEXT');
  } catch (err) {
    if (!String(err?.message || err).includes('duplicate column name')) throw err;
  }
  try {
    db.exec("ALTER TABLE jobs ADD COLUMN repost_confidence TEXT NOT NULL DEFAULT 'none'");
  } catch (err) {
    if (!String(err?.message || err).includes('duplicate column name')) throw err;
  }
  try {
    db.exec('ALTER TABLE user_jobs ADD COLUMN furthest_stage TEXT');
  } catch (err) {
    if (!String(err?.message || err).includes('duplicate column name')) throw err;
  }
  // Backfill furthest_stage for existing rows from their current status.
  // Forward-progression statuses encode the stage they reached; terminal ones
  // (rejected, archived, error variants) are left NULL so the funnel handler
  // can approximate them from context.
  try {
    db.exec(`
      UPDATE user_jobs SET furthest_stage = CASE status
        WHEN 'tailored'          THEN 'tailored'
        WHEN 'applied'           THEN 'applied'
        WHEN 'interview'         THEN 'interview'
        WHEN 'offer'             THEN 'offer'
        WHEN 'rejected'          THEN 'applied'
        ELSE NULL
      END
      WHERE furthest_stage IS NULL
    `);
  } catch {}

  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS user_facts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category TEXT NOT NULL DEFAULT 'general',
        fact_text TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_facts_user ON user_facts(user_id);
    `);
  } catch (err) {
    if (!String(err?.message || err).includes('already exists')) {
      throw err;
    }
  }

  db.exec(
    `UPDATE users
     SET is_admin = 1
     WHERE id = (SELECT id FROM users ORDER BY created_at ASC, id ASC LIMIT 1)
       AND NOT EXISTS (SELECT 1 FROM users WHERE is_admin = 1)`
  );
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS search_runs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        run_type TEXT NOT NULL DEFAULT 'search',
        trigger_source TEXT NOT NULL DEFAULT 'manual',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        terms_json TEXT NOT NULL DEFAULT '[]',
        boards_json TEXT NOT NULL DEFAULT '[]',
        portals_json TEXT NOT NULL DEFAULT '[]',
        total_found INTEGER NOT NULL DEFAULT 0,
        after_location INTEGER NOT NULL DEFAULT 0,
        after_normalize INTEGER NOT NULL DEFAULT 0,
        after_dedup INTEGER NOT NULL DEFAULT 0,
        server_ingested INTEGER NOT NULL DEFAULT 0,
        server_deduped INTEGER NOT NULL DEFAULT 0,
        errors_json TEXT NOT NULL DEFAULT '[]',
        sample_dropped_json TEXT NOT NULL DEFAULT '[]',
        response_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_search_runs_user_created ON search_runs(user_id, created_at DESC);
    `);
  } catch (err) {
    if (!String(err?.message || err).includes('already exists')) {
      throw err;
    }
  }

  const searchRunCols = new Set(
    db
      .prepare('PRAGMA table_info(search_runs)')
      .all()
      .map((c) => c.name)
  );
  const searchRunMigrations = [
    ['run_type', "ALTER TABLE search_runs ADD COLUMN run_type TEXT NOT NULL DEFAULT 'search'"],
    [
      'trigger_source',
      "ALTER TABLE search_runs ADD COLUMN trigger_source TEXT NOT NULL DEFAULT 'manual'",
    ],
    ['duration_ms', 'ALTER TABLE search_runs ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0'],
    ['portals_json', "ALTER TABLE search_runs ADD COLUMN portals_json TEXT NOT NULL DEFAULT '[]'"],
    ['response_json', 'ALTER TABLE search_runs ADD COLUMN response_json TEXT'],
  ];
  for (const [col, sql] of searchRunMigrations) {
    if (!searchRunCols.has(col)) {
      try {
        db.exec(sql);
      } catch (err) {
        if (!String(err?.message || err).includes('duplicate column')) {
          throw err;
        }
      }
    }
  }

  initConnectionsStore(db);
  seedSystemSettingsFromEnv(db, env);
  backfillReposts(db);

  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS application_submissions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        confirmed_at INTEGER NOT NULL,
        cv_version TEXT,
        cv_label TEXT,
        answers_json TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT 'extension',
        follow_up_at INTEGER,
        follow_up_note TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(user_id, job_id)
      );
      CREATE INDEX IF NOT EXISTS idx_application_submissions_user_job ON application_submissions(user_id, job_id);
    `);
  } catch (err) {
    if (!String(err?.message || err).includes('already exists')) {
      throw err;
    }
  }
}
