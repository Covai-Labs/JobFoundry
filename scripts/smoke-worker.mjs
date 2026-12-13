import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

// Run from the fresh data directory with both services on their packaged ports.
async function request(path, { body, bearer } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const response = await fetch(`http://127.0.0.1:8080${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    body: JSON.stringify(body),
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(65_000),
  });
  if (!response.ok) {
    throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
  }
  return response;
}

async function waitFor(check, timeout) {
  const deadline = Date.now() + timeout;
  do {
    if (await check()) return true;
    await delay(500);
  } while (Date.now() < deadline);
  return false;
}

const ready = await waitFor(async () => {
  try {
    const options = { signal: AbortSignal.timeout(1000), redirect: 'error' };
    const [ingest, worker] = await Promise.all([
      fetch('http://127.0.0.1:8080/health', options),
      fetch('http://127.0.0.1:8081/readyz', options),
    ]);
    return (
      ingest.ok &&
      worker.ok &&
      (await ingest.json()).ok === true &&
      (await worker.json()).status === 'ready'
    );
  } catch {
    return false;
  }
}, 360_000);
assert.ok(ready, 'The ingest API and Python worker did not become ready');

const registration = await request('/api/v1/auth/register', {
  body: {
    email: 'worker-smoke@example.com',
    password: randomUUID(),
    name: 'Smoke Candidate',
  },
});
const { token: bearer, user } = await registration.json();
await request('/api/v1/resumes', {
  bearer,
  body: {
    title: 'Smoke Resume',
    resumeJson: {
      basics: { name: 'Smoke Candidate', label: 'Software Engineer' },
      skills: [{ name: 'Engineering', keywords: ['JavaScript', 'SQLite'] }],
    },
  },
});
const ingest = await request('/api/v1/jobs/ingest', {
  bearer: user.apiKey,
  body: [
    {
      title: 'Software Engineer',
      company: 'Example',
      url: 'https://example.com/jobs/worker-smoke',
      source: 'greenhouse',
      description: 'Build distributed systems and maintain production services.',
    },
  ],
});
const { ids } = await ingest.json();
assert.equal(ids.length, 1);

const scored = await waitFor(async () => {
  const score = await request(`/api/v1/jobs/${ids[0]}/score`, { body: {}, bearer });
  const { job } = await score.json();
  return job.fit_score === 80 && job.status === 'rejected_by_score';
}, 15_000);
assert.ok(scored, 'The packaged worker did not score the job using the stub provider');

const preview = await request('/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-folio', {
  bearer,
});
assert.equal(preview.headers.get('content-type'), 'application/pdf');
const pdf = Buffer.from(await preview.arrayBuffer());
assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');

const entries = await readdir('.', { recursive: true });
assert.deepEqual(
  entries.filter((name) => /\.(db|sqlite3?)$/i.test(name)),
  ['jobfoundry.db']
);
assert.ok(!entries.includes('jobs'), 'Unexpected jobs staging directory');
console.log('Scoring and Folio PDF rendering passed with one jobfoundry.db.');
