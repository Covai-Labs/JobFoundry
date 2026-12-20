import { randomUUID } from 'node:crypto';
import { normalizeJob } from './normalize.mjs';
import { insertIfNew } from './dedup.mjs';

const prefixes = [
  'https://www.foundit.in/job/',
  'https://www.naukri.com/job-listings-',
  'https://www.linkedin.com/jobs/view/',
  'https://www.iimjobs.com/j/',
  'https://www.iimjobs.com/job/',
  'https://www.hirist.tech/j/',
  'https://www.hirist.tech/job/',
];
const indeedPrefix = 'https://in.indeed.com/viewjob?jk=';

function posting(url) {
  if (url.startsWith(indeedPrefix)) {
    const id = url.slice(indeedPrefix.length);
    return /^[a-z0-9]{8,64}$/i.test(id) ? { prefix: indeedPrefix, id } : null;
  }
  const prefix = prefixes.find((p) => url.startsWith(p));
  if (!prefix) return null;
  const slug = url
    .slice(prefix.length)
    .replace(/\/$/, '')
    .replace(/\.html$/, '');
  const id = slug.slice(slug.lastIndexOf('-') + 1);
  return /^[\w%+.-]+$/.test(slug) && /^\d+$/.test(id) ? { prefix, id } : null;
}

function storedPostingId(url) {
  if (url.startsWith('https://in.indeed.com/viewjob?')) {
    try {
      const id = new URL(url).searchParams.get('jk');
      return id && /^[a-z0-9]{8,64}$/i.test(id) ? id : null;
    } catch {
      return null;
    }
  }
  return posting(url.split(/[?#]/)[0])?.id ?? null;
}

// A late confirmation may race a manual import. Preserve later funnel stages.
function record(db, row, user, action, portal) {
  const scoped = user !== 'legacy-admin' && user !== 'dev-user';
  const candidates = db
    .prepare('SELECT id,url,status FROM jobs WHERE id=? OR url=? OR url LIKE ?')
    .all(row.id, row.url, new URL(portal.prefix).origin + '/%' + portal.id + '%')
    .filter((r) => r.id === row.id || r.url === row.url || storedPostingId(r.url) === portal.id);
  const lookup = db.prepare(
    'SELECT status,furthest_stage FROM user_jobs WHERE user_id=? AND job_id=?'
  );
  const linked = candidates.find((r) => !scoped || lookup.get(user, r.id));
  if (action === 'check') return { known: Boolean(linked) };
  const jobId = linked?.id ?? candidates[0]?.id ?? insertIfNew(db, row).id;
  if (scoped) {
    db.prepare(
      `INSERT INTO user_jobs (id,user_id,job_id,status,furthest_stage,created_at,updated_at)
      VALUES (?,?,?,'applied','applied',?,?)
      ON CONFLICT(user_id,job_id) DO UPDATE SET status='applied',furthest_stage='applied',updated_at=excluded.updated_at
      WHERE user_jobs.status IN ('new','saved','tailored','queued','evaluating','score_failed','rejected_by_score')
      AND COALESCE(user_jobs.furthest_stage,'') NOT IN ('applied','interview','offer')`
    ).run('uj_' + user + '_' + jobId, user, jobId, row.created_at, row.updated_at);
  } else {
    db.prepare(
      "UPDATE jobs SET status='applied', updated_at=? WHERE id=? AND status IN ('new','saved','tailored','queued','evaluating','score_failed','rejected_by_score')"
    ).run(row.updated_at, jobId);
  }
  // Record the fact even if someone archived the job during delivery.
  // A replay must never replace an existing CV, answers or follow-up notes.
  db.prepare(
    `INSERT INTO application_submissions
    (id,user_id,job_id,confirmed_at,cv_label,source,created_at,updated_at)
    VALUES (?,?,?,?,'Portal default résumé','extension',?,?)
    ON CONFLICT(user_id,job_id) DO NOTHING`
  ).run(randomUUID(), user, jobId, row.confirmedAt, row.created_at, row.updated_at);
  // Acknowledgement covers the submission. The board may retain a later or terminal status.
  const trackerStatus = scoped
    ? lookup.get(user, jobId).status
    : db.prepare('SELECT status FROM jobs WHERE id=?').get(jobId).status;
  return { known: Boolean(linked), id: jobId, recorded: true, trackerStatus };
}

export function registerSpray(app, db, authenticate, checkRateLimit) {
  const rateLimit = { max: 360, timeWindow: '1 minute' };
  app.post(
    '/api/v1/spray/tracker',
    { config: { rateLimit }, rateLimit },
    async (request, reply) => {
      if (!checkRateLimit(request, reply, rateLimit.max) || !authenticate(request, reply)) return;
      const { action, job } = request.body ?? {};
      if (
        !['check', 'confirmed'].includes(action) ||
        ![job?.title, job?.company, job?.url].every(
          (v) => typeof v === 'string' && v.trim() && v.length <= 1024
        )
      )
        return reply.code(400).send({ error: 'Expected a portal job and tracker action' });
      const portal = posting(job.url);
      if (!portal) return reply.code(400).send({ error: 'Invalid portal URL' });
      const row = normalizeJob({
        url: job.url,
        title: job.title,
        company: job.company,
        source: 'Spray-n-Pray',
      });
      row.confirmedAt =
        Number.isSafeInteger(job.confirmedAt) &&
        job.confirmedAt > 0 &&
        job.confirmedAt <= row.created_at
          ? job.confirmedAt
          : row.created_at;
      return db.transaction(() => record(db, row, request.user.id, action, portal)).immediate();
    }
  );
}
