import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.mjs';
import { buildApp } from '../src/app.mjs';

function setupApp() {
  const db = openDb({ path: ':memory:' });
  const app = buildApp({ db, apiKeys: ['testkey'], logger: false });

  const now = Date.now();
  db.prepare(
    `INSERT INTO jobs (id, title, company, url, source, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'job-1',
    'Senior Engineer',
    'Acme',
    'https://jobs.lever.co/acme/123',
    'lever',
    'tailored',
    now,
    now
  );

  return {
    db,
    app,
    headers: { Authorization: 'Bearer testkey' },
    cleanup() {
      db.close();
    },
  };
}

test('POST /api/v1/jobs/:id/application confirms submission, marks job applied, and deduplicates retries', async () => {
  const { db, app, headers, cleanup } = setupApp();
  try {
    const confirmedAt = 1765800000000;
    const followUpAt = confirmedAt + 7 * 24 * 60 * 60 * 1000;
    const payload = {
      confirmedAt,
      cvVersion: 'a1b2c3d4e5f6',
      cvLabel: 'resume.pdf · a1b2c3d4e5f6',
      source: 'extension',
      followUpAt,
      followUpNote: 'Check in with recruiting',
      answers: [
        {
          question: 'Why Acme?',
          answer: 'Built distributed queues at scale.',
          status: 'submitted',
          source: 'saved',
        },
        {
          question: 'Optional note',
          answer: 'Work in progress draft',
          status: 'draft',
          source: 'draft',
        },
      ],
    };

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/job-1/application',
      headers,
      payload,
    });
    assert.equal(first.statusCode, 200);
    const firstBody = first.json();
    assert.equal(firstBody.ok, true);
    assert.equal(firstBody.job.status, 'applied');
    assert.equal(firstBody.application.confirmed_at, confirmedAt);
    assert.equal(firstBody.application.cv_version, 'a1b2c3d4e5f6');
    assert.equal(firstBody.application.follow_up_at, followUpAt);
    assert.equal(firstBody.application.answers.length, 2);
    assert.equal(firstBody.application.answers[0].status, 'submitted');
    assert.equal(firstBody.application.answers[1].status, 'draft');

    // Move job to interview, then retry POST — must preserve 'interview' status
    await app.inject({
      method: 'PATCH',
      url: '/api/v1/jobs/job-1',
      headers,
      payload: { status: 'interview' },
    });
    const retry = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/job-1/application',
      headers,
      payload,
    });
    assert.equal(retry.statusCode, 200);
    const rows = db.prepare('SELECT id FROM application_submissions WHERE job_id = ?').all('job-1');
    assert.equal(rows.length, 1);
    assert.equal(retry.json().application.id, firstBody.application.id);
    assert.equal(retry.json().job.status, 'interview');

    // GET /api/v1/jobs/:id includes the application record
    const getJob = await app.inject({ method: 'GET', url: '/api/v1/jobs/job-1', headers });
    assert.equal(getJob.statusCode, 200);
    assert.equal(getJob.json().job.application.id, firstBody.application.id);
  } finally {
    await app.close();
    cleanup();
  }
});

test('PATCH /api/v1/jobs/:id/application allows corrections and manual submission works outside extension', async () => {
  const { app, headers, cleanup } = setupApp();
  try {
    // Manual submission outside extension
    const manual = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/job-1/application',
      headers,
      payload: {
        confirmedAt: '2026-12-10T10:00:00.000Z',
        cvVersion: 'master',
        cvLabel: 'Master Resume',
        source: 'manual',
        answers: [],
      },
    });
    assert.equal(manual.statusCode, 200);
    assert.equal(manual.json().application.source, 'manual');

    // Correction via PATCH
    const correctedDate = Date.parse('2026-12-11T12:00:00.000Z');
    const patched = await app.inject({
      method: 'PATCH',
      url: '/api/v1/jobs/job-1/application',
      headers,
      payload: {
        confirmedAt: correctedDate,
        cvVersion: 'tailored-v2',
        answers: [
          {
            question: 'Why Acme?',
            answer: 'Corrected final answer',
            status: 'submitted',
            source: 'manual',
          },
        ],
      },
    });
    assert.equal(patched.statusCode, 200);
    assert.equal(patched.json().application.confirmed_at, correctedDate);
    assert.equal(patched.json().application.cv_version, 'tailored-v2');
    assert.equal(patched.json().application.answers[0].answer, 'Corrected final answer');
  } finally {
    await app.close();
    cleanup();
  }
});

test('application endpoints reject invalid payloads and unknown jobs', async () => {
  const { app, headers, cleanup } = setupApp();
  try {
    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/does-not-exist/application',
      headers,
      payload: {},
    });
    assert.equal(missing.statusCode, 404);

    const badDate = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/job-1/application',
      headers,
      payload: { confirmedAt: 'not-a-date' },
    });
    assert.equal(badDate.statusCode, 400);

    const badAnswers = await app.inject({
      method: 'POST',
      url: '/api/v1/jobs/job-1/application',
      headers,
      payload: { answers: 'not-an-array' },
    });
    assert.equal(badAnswers.statusCode, 400);
  } finally {
    await app.close();
    cleanup();
  }
});
