import { normalizeJob } from './normalize.mjs';
import { insertIfNew } from './dedup.mjs';

// Never enqueue fetch, score or tailor work for a portal confirmation.
export function registerSpray(app, db, authenticate) {
  app.post('/api/v1/spray/tracker', async (request, reply) => {
    if (!authenticate(request, reply)) return;
    const { action, job } = request.body ?? {};
    if (
      !['check', 'confirmed'].includes(action) ||
      ![job?.title, job?.company, job?.url].every(
        (v) => typeof v === 'string' && v.trim() && v.length <= 1024
      ) ||
      !/^https:\/\/www\.(?:foundit\.in\/job\/|naukri\.com\/job-listings-)(?:[\w%+.-]+-)?\d+\/?$/.test(
        job.url
      )
    )
      return reply.code(400).send({ error: 'Expected a portal job and tracker action' });
    const user = request.user.id;
    const scoped = user !== 'legacy-admin' && user !== 'dev-user';
    const row = normalizeJob({
      url: job.url,
      title: job.title,
      company: job.company,
      source: 'Spray-n-Pray',
    });
    const prefix = job.url.startsWith('https://www.foundit.in/')
      ? 'https://www.foundit.in/job/'
      : 'https://www.naukri.com/job-listings-';
    const id = job.url.match(/(\d+)\/?$/)[1];
    return db.transaction(() => {
      // Portal slugs and tracking parameters can change without changing the posting.
      const matches = db
        .prepare('SELECT id,url,status FROM jobs WHERE url LIKE ?')
        .all(prefix + '%' + id + '%')
        .filter((r) => r.url.split(/[?#]/)[0].match(/(\d+)\/?$/)?.[1] === id);
      const known = matches.some((r) =>
        scoped
          ? db.prepare('SELECT 1 FROM user_jobs WHERE user_id=? AND job_id=?').get(user, r.id)
          : true
      );
      if (action === 'check' || known) return { known };
      const jobId = matches[0]?.id ?? insertIfNew(db, { ...row, status: 'applied' }).id;
      if (scoped) {
        db.prepare(
          "INSERT INTO user_jobs (id,user_id,job_id,status,furthest_stage,created_at,updated_at) VALUES (?,?,?,'applied','applied',?,?)"
        ).run('uj_' + user + '_' + jobId, user, jobId, row.created_at, row.updated_at);
      }
      return { known: false, id: jobId };
    })();
  });
}
