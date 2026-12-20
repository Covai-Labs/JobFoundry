import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db/index.mjs';
import { buildApp } from '../src/app.mjs';
import { loadConfig } from '../src/config.mjs';

const JD =
  'Senior backend engineer working on distributed payment platforms. You will design and operate high throughput services, own reliability, and mentor other engineers across the payments organisation. Experience with Go, Kubernetes and event driven systems is expected for this role.';

function makeApp() {
  const db = openDb({ path: ':memory:' });
  const app = buildApp({ db, apiKeys: ['testkey'] });
  return { app, db };
}

function payload() {
  return [
    {
      title: 'Backend Engineer',
      company: 'Acme Corp',
      location: 'Berlin, DE',
      url: 'https://acme.example/j/42',
      source: 'greenhouse',
      postedAt: '2026-08-01T12:00:00Z',
      description: JD,
    },
  ];
}

test('GET /health returns ok:true without auth', async () => {
  const { app } = makeApp();
  const res = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true });
  await app.close();
});

test('POST /api/v1/jobs/ingest without an API key returns 401', async () => {
  const { app } = makeApp();
  const res = await app.inject({ method: 'POST', url: '/api/v1/jobs/ingest', payload: payload() });
  assert.equal(res.statusCode, 401);
  await app.close();
});

test('POST /api/v1/jobs/ingest with a wrong API key returns 401', async () => {
  const { app } = makeApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers: { authorization: 'Bearer wrongkey' },
    payload: payload(),
  });
  assert.equal(res.statusCode, 401);
  await app.close();
});

test('valid key + valid payload ingests and returns counts', async () => {
  const { app, db } = makeApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers: { authorization: 'Bearer testkey' },
    payload: payload(),
  });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ingested, 1);
  assert.equal(body.deduped, 0);
  assert.equal(body.ids.length, 1);
  assert.match(body.ids[0], /^[0-9a-f]{40}$/);
  const row = db.prepare('SELECT * FROM jobs WHERE url = ?').get('https://acme.example/j/42');
  assert.ok(row);
  assert.equal(row.status, 'new');
  assert.equal(row.liveness, 'unknown');
  assert.match(row.fingerprint, /^[0-9a-f]{16}$/);
  await app.close();
});

test('wrapped { jobs: [...] } body form is accepted', async () => {
  const { app } = makeApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers: { authorization: 'Bearer testkey' },
    payload: { jobs: payload() },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().ingested, 1);
  await app.close();
});

test('second ingest of the same URL is deduped and ids stay stable', async () => {
  const { app } = makeApp();
  const first = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers: { authorization: 'Bearer testkey' },
    payload: payload(),
  });
  const second = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers: { authorization: 'Bearer testkey' },
    payload: payload(),
  });
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.deepEqual(second.json(), { ingested: 0, deduped: 1, ids: first.json().ids });
  await app.close();
});

test('same content from two agencies is deduped to one authoritative row', async () => {
  const { app } = makeApp();
  const first = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers: { authorization: 'Bearer testkey' },
    payload: [
      {
        title: 'Backend Engineer',
        company: 'Acme Corp',
        url: 'https://acme.example/j/42',
        source: 'greenhouse',
        description: JD,
      },
    ],
  });
  const second = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers: { authorization: 'Bearer testkey' },
    payload: [
      {
        title: 'Platform Engineer',
        company: 'Hays',
        url: 'https://hays.example/listing/7',
        source: 'lever',
        description: JD,
      },
    ],
  });
  assert.equal(first.json().ingested, 1);
  assert.equal(second.json().ingested, 0);
  assert.equal(second.json().deduped, 1);
  assert.deepEqual(second.json().ids, first.json().ids);
  await app.close();
});

test('invalid payload shape returns 400 with detail', async () => {
  const { app } = makeApp();
  const cases = [
    { payload: { jobs: [] }, label: 'object body' },
    { payload: [], label: 'empty array' },
    { payload: 'nope', headers: { 'content-type': 'application/json' }, label: 'string body' },
    { payload: [{ title: 'no url' }], label: 'job with invalid url' },
  ];
  for (const c of cases) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/ingest',
      headers: { authorization: 'Bearer testkey', ...(c.headers ?? {}) },
      payload: c.payload,
    });
    assert.equal(res.statusCode, 400, c.label);
    assert.ok(res.json().error, `detail missing for ${c.label}`);
  }

  // Batch cap test (>200 jobs)
  const hugeBatch = Array.from({ length: 201 }, (_, i) => ({
    title: `Job ${i}`,
    company: 'Acme',
    url: `https://acme.example/job/${i}`,
    source: 'greenhouse',
  }));
  const batchRes = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers: { authorization: 'Bearer testkey' },
    payload: hugeBatch,
  });
  assert.equal(batchRes.statusCode, 400);
  assert.match(batchRes.json().error, /batch size exceeds maximum/);

  await app.close();
});

test('GET /api/v1/extension/config returns seed configuration bundle', async () => {
  const { app } = makeApp();
  // Unauthenticated returns null apiKey
  const unauthRes = await app.inject({ method: 'GET', url: '/api/v1/extension/config' });
  assert.equal(unauthRes.statusCode, 200);
  assert.equal(unauthRes.json().apiKey, null);

  // Authenticated returns the apiKey
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/extension/config',
    headers: { authorization: 'Bearer testkey' },
  });
  assert.equal(res.statusCode, 200);
  const data = res.json();
  assert.equal(data.apiKey, 'testkey');
  assert.equal(data.scanIntervalHours, 6);
  assert.equal(data.fitThreshold, 75);
  assert.ok(data.serverUrl);
  await app.close();
});

test('loadConfig reads env with defaults', () => {
  const config = loadConfig({});
  assert.equal(config.port, 8080);
  assert.deepEqual(config.apiKeys, []);
  assert.equal(config.dbPath, './data/jobfoundry.db');
  assert.equal(config.artifactsDir, './data/artifacts');
  assert.equal(config.serverUrl, 'http://localhost:8080');

  const custom = loadConfig({
    PORT: '9000',
    API_KEYS: 'a, b,,c',
    DB_PATH: ':memory:',
    ARTIFACTS_DIR: '/custom/artifacts',
    SERVER_URL: 'https://jobs.example.com',
  });
  assert.equal(custom.port, 9000);
  assert.deepEqual(custom.apiKeys, ['a', 'b', 'c']);
  assert.equal(custom.dbPath, ':memory:');
  assert.equal(custom.artifactsDir, '/custom/artifacts');
  assert.equal(custom.serverUrl, 'https://jobs.example.com');
});

test('GET /api/v1/jobs supports sort_by and order query parameters', async () => {
  const { app, db } = makeApp();
  const now = Date.now();
  db.prepare(
    'INSERT INTO jobs (id, title, company, url, source, fit_score, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'j1',
    'Beta Engineer',
    'Zeta Corp',
    'https://example.com/1',
    'test',
    50,
    'new',
    now - 2000,
    now - 2000
  );
  db.prepare(
    'INSERT INTO jobs (id, title, company, url, source, fit_score, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'j2',
    'Alpha Engineer',
    'Acme Corp',
    'https://example.com/2',
    'test',
    90,
    'new',
    now - 1000,
    now - 1000
  );

  // Sort by fit_score desc
  const scoreRes = await app.inject({
    method: 'GET',
    url: '/api/v1/jobs?sort_by=fit_score&order=desc',
    headers: { authorization: 'Bearer testkey' },
  });
  assert.equal(scoreRes.statusCode, 200);
  const scoreJobs = scoreRes.json().jobs;
  assert.equal(scoreJobs[0].id, 'j2'); // 90 > 50

  // Sort by title asc
  const titleRes = await app.inject({
    method: 'GET',
    url: '/api/v1/jobs?sort_by=title&order=asc',
    headers: { authorization: 'Bearer testkey' },
  });
  assert.equal(titleRes.statusCode, 200);
  const titleJobs = titleRes.json().jobs;
  assert.equal(titleJobs[0].title, 'Alpha Engineer');

  await app.close();
});

test('GET /api/v1/jobs filters by company case-insensitively', async () => {
  const { app, db } = makeApp();
  const now = Date.now();
  const insert = db.prepare(
    'INSERT INTO jobs (id, title, company, url, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  insert.run('jc1', 'Engineer', 'Acme Corp', 'https://example.com/c1', 'test', now, now);
  insert.run('jc2', 'Engineer', 'Beta Inc', 'https://example.com/c2', 'test', now, now);

  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/jobs?company=acme%20corp',
    headers: { authorization: 'Bearer testkey' },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    res.json().jobs.map((job) => job.id),
    ['jc1']
  );

  await app.close();
});

test('GET /api/v1/jobs filters by company for registered users', async () => {
  const db = openDb({ path: ':memory:' });
  const app = buildApp({ db, jwtSecret: 'test-secret' });

  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'company-filter@test.com', password: 'password123' },
  });
  const apiKey = reg.json().user.apiKey;
  const headers = { authorization: `Bearer ${apiKey}` };

  const [acme] = payload();
  const ingest = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers,
    payload: [
      acme,
      {
        ...acme,
        title: 'Frontend Engineer',
        company: 'Beta Inc',
        url: 'https://beta.example/j/7',
        // Distinct text keeps SimHash from collapsing this into the Acme posting.
        description: `${acme.description} You will also own the React dashboard and its design system.`,
      },
    ],
  });
  assert.equal(ingest.statusCode, 200);

  const all = await app.inject({ method: 'GET', url: '/api/v1/jobs', headers });
  assert.equal(all.json().jobs.length, 2);

  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/jobs?company=beta%20inc',
    headers,
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    res.json().jobs.map((job) => job.company),
    ['Beta Inc']
  );

  await app.close();
});

test('POST /api/v1/jobs/:id/sanitize sanitizes title and description', async () => {
  const { app, db } = makeApp();
  const now = Date.now();
  db.prepare(
    'INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'j-messy',
    '0 notifications',
    'LinkedIn',
    'https://example.com/posting',
    'linkedin',
    '# Senior Cloud Architect at CloudScale\nLocation: Remote\nRequirements:\n- Kubernetes\n- Terraform\nResponsibilities:\nArchitect multi-region systems.',
    now,
    now
  );

  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/j-messy/sanitize',
    headers: { authorization: 'Bearer testkey' },
    payload: { refetch: false },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.notEqual(body.job.title, '0 notifications');
  assert.equal(body.job.title, 'Senior Cloud Architect');
  await app.close();
});

test('POST /api/v1/jobs/:id/score resets scoring status and triggers worker', async (t) => {
  const calls = [];
  const server = createServer((request, response) => {
    calls.push([request.method, request.url]);
    response.writeHead(204).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const previousTailorPort = process.env.TAILOR_PORT;
  process.env.TAILOR_PORT = String(server.address().port);
  t.after(async () => {
    if (previousTailorPort === undefined) delete process.env.TAILOR_PORT;
    else process.env.TAILOR_PORT = previousTailorPort;
    await new Promise((resolve) => server.close(resolve));
  });

  const db = openDb({ path: ':memory:' });
  const app = buildApp({ db, apiKeys: ['testkey'] });

  const now = Date.now();
  db.prepare(
    'INSERT INTO jobs (id, title, company, url, source, description, fit_score, fit_notes, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'j-rescore',
    'Senior Frontend Engineer',
    'Acme Corp',
    'https://example.com/posting',
    'linkedin',
    'Full JD requirements and responsibilities for frontend engineer.',
    85,
    JSON.stringify({ summary: 'Strong match' }),
    'reviewed',
    now,
    now
  );

  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/j-rescore/score',
    headers: { authorization: 'Bearer testkey' },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.job.id, 'j-rescore');
  assert.equal(body.job.fit_score, null);
  assert.equal(body.job.status, 'new');

  const resAlias = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/j-rescore/rescore',
    headers: { authorization: 'Bearer testkey' },
  });
  assert.equal(resAlias.statusCode, 200);
  assert.equal(resAlias.json().ok, true);

  assert.deepEqual(calls, [
    ['POST', '/api/v1/worker/tick'],
    ['POST', '/api/v1/worker/tick'],
  ]);

  await app.close();
});

test('GET /api/v1/jobs supports limit, offset, and returns total count', async () => {
  const { app } = makeApp();

  await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/ingest',
    headers: { authorization: 'Bearer testkey' },
    payload: [
      { title: 'Job A', company: 'Co A', url: 'https://example.com/p/1', source: 'linkedin' },
      { title: 'Job B', company: 'Co B', url: 'https://example.com/p/2', source: 'linkedin' },
      { title: 'Job C', company: 'Co C', url: 'https://example.com/p/3', source: 'linkedin' },
    ],
  });

  const page1 = await app.inject({
    method: 'GET',
    url: '/api/v1/jobs?sort_by=title&order=asc&limit=2&offset=0',
    headers: { authorization: 'Bearer testkey' },
  });
  assert.equal(page1.statusCode, 200);
  const body1 = page1.json();
  assert.equal(body1.total, 3);
  assert.equal(body1.limit, 2);
  assert.equal(body1.offset, 0);
  assert.deepEqual(
    body1.jobs.map((j) => j.title),
    ['Job A', 'Job B']
  );

  const page2 = await app.inject({
    method: 'GET',
    url: '/api/v1/jobs?sort_by=title&order=asc&limit=2&offset=2',
    headers: { authorization: 'Bearer testkey' },
  });
  assert.equal(page2.statusCode, 200);
  const body2 = page2.json();
  assert.equal(body2.total, 3);
  assert.equal(body2.offset, 2);
  assert.deepEqual(
    body2.jobs.map((j) => j.title),
    ['Job C']
  );

  await app.close();
});

test('Spray checks are read-only, confirmations are idempotent and never overwrite a tracked job', async (t) => {
  const { app, db } = makeApp();
  t.after(() => app.close());
  const job = { title: 'Analyst', company: 'Acme', url: 'https://www.foundit.in/job/analyst-123' };
  const call = (action, url = job.url) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/spray/tracker',
      headers: { authorization: 'Bearer testkey' },
      payload: { action, job: { ...job, url } },
    });
  assert.equal((await call('confirmed', 'https://example.org/job/123')).statusCode, 400);
  assert.equal((await call('check')).json().known, false);
  assert.equal(db.prepare('SELECT count(*) n FROM jobs').get().n, 0);
  assert.equal((await call('confirmed')).statusCode, 200);
  assert.equal(db.prepare('SELECT status FROM jobs').get().status, 'applied');
  db.prepare("UPDATE jobs SET status='offer'").run();
  assert.equal((await call('confirmed', 'https://www.foundit.in/job/123')).json().known, true);
  assert.deepEqual(
    db
      .prepare('SELECT status FROM jobs')
      .all()
      .map((r) => r.status),
    ['offer']
  );
});

test('Spray isolates portal history per user and does not queue a fetch', async (t) => {
  const db = openDb({ path: ':memory:' });
  const app = buildApp({ db, jwtSecret: 'test-secret' });
  t.after(() => app.close());
  async function register(email) {
    const result = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password: 'password123' },
    });
    return result.json().user.apiKey;
  }
  const first = await register('first@testing.example');
  const second = await register('second@testing.example');
  const job = {
    title: 'Engineer',
    company: 'Acme',
    url: 'https://www.naukri.com/job-listings-test-123',
  };
  const call = (key, action) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/spray/tracker',
      headers: { authorization: 'Bearer ' + key },
      payload: { action, job },
    });
  assert.equal((await call('invalid', 'confirmed')).statusCode, 401);
  assert.equal((await call(first, 'confirmed')).statusCode, 200);
  assert.equal((await call(first, 'check')).json().known, true);
  assert.equal(db.prepare('SELECT status FROM jobs').get().status, 'new');
  db.prepare("UPDATE user_jobs SET status='saved',furthest_stage='captured'").run();
  assert.equal((await call(first, 'confirmed')).json().recorded, true);
  assert.equal(db.prepare('SELECT status FROM user_jobs').get().status, 'applied');
  assert.equal((await call(first, 'confirmed')).json().recorded, true);
  db.prepare("UPDATE user_jobs SET status='archived'").run();
  const replay = (await call(first, 'confirmed')).json();
  assert.equal(replay.recorded, true);
  assert.equal(replay.trackerStatus, 'archived');
  assert.equal(db.prepare('SELECT status FROM user_jobs').get().status, 'archived');
  assert.equal(db.prepare('SELECT count(*) n FROM application_submissions').get().n, 1);
  assert.equal((await call(second, 'check')).json().known, false);
  assert.equal((await call(second, 'confirmed')).statusCode, 200);
  assert.equal(db.prepare("SELECT count(*) n FROM user_jobs WHERE status='applied'").get().n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM application_submissions').get().n, 2);
  assert.equal(db.prepare('SELECT count(*) n FROM relay_tasks').get().n, 0);
});

test('Spray records distinct portals and Indeed query IDs, rejecting foreign lookalikes', async (t) => {
  const { db, app } = makeApp();
  t.after(() => app.close());
  const call = (url, action = 'confirmed') =>
    app.inject({
      method: 'POST',
      url: '/api/v1/spray/tracker',
      headers: { authorization: 'Bearer testkey' },
      payload: { action, job: { title: 'Engineer', company: 'Acme', url } },
    });
  for (const url of [
    'https://www.linkedin.com/jobs/view/123/',
    'https://www.iimjobs.com/j/test-123.html',
    'https://www.hirist.tech/j/test-123',
    'https://in.indeed.com/viewjob?jk=abc1234567',
    'https://in.indeed.com/viewjob?jk=abc1234568',
  ]) {
    assert.equal((await call(url, 'check')).json().known, false, url);
    assert.equal((await call(url)).json().recorded, true, url);
    assert.equal((await call(url, 'check')).json().known, true, url);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM jobs').get().n, 5);
  for (const url of [
    'https://www.linkedin.com.bad.com/jobs/view/123',
    'https://www.hirist.tech/j/applied',
    'https://in.indeed.com/viewjob?jk=abc1234567&redirect=bad',
  ])
    assert.equal((await call(url)).statusCode, 400);
});
