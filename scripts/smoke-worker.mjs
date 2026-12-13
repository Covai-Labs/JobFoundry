import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { request as send } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';

// Run from the fresh data directory with both services on their packaged ports.
async function request(path, { body, bearer, port = 8080, timeout = 65_000 } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  // Connect straight to loopback. The API path cannot change the destination.
  const response = await new Promise((resolve, reject) => {
    const outgoing = send(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: body === undefined ? 'GET' : 'POST',
        headers,
        signal: AbortSignal.timeout(timeout),
      },
      resolve
    );
    outgoing.once('error', reject);
    outgoing.end(JSON.stringify(body));
  });
  const bytes = await buffer(response);
  assert.ok(
    response.statusCode >= 200 && response.statusCode < 300,
    `${path} returned ${response.statusCode}: ${bytes.toString('utf8')}`
  );
  return { headers: response.headers, bytes, json: () => JSON.parse(bytes.toString('utf8')) };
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
    const [ingest, worker] = await Promise.all([
      request('/health', { timeout: 1000 }),
      request('/readyz', { port: 8081, timeout: 1000 }),
    ]);
    return ingest.json().ok === true && worker.json().status === 'ready';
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
const { token: bearer, user } = registration.json();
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
const { ids } = ingest.json();
assert.equal(ids.length, 1);

const scored = await waitFor(async () => {
  const score = await request(`/api/v1/jobs/${ids[0]}/score`, { body: {}, bearer });
  const { job } = score.json();
  return job.fit_score === 80 && job.status === 'rejected_by_score';
}, 15_000);
assert.ok(scored, 'The packaged worker did not score the job using the stub provider');

const preview = await request('/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-folio', {
  bearer,
});
assert.equal(preview.headers['content-type'], 'application/pdf');
assert.equal(preview.bytes.subarray(0, 5).toString('ascii'), '%PDF-');

const entries = await readdir('.', { recursive: true });
assert.deepEqual(
  entries.filter((name) => /\.(db|sqlite3?)$/i.test(name)),
  ['jobfoundry.db']
);
assert.ok(!entries.includes('jobs'), 'Unexpected jobs staging directory');
console.log('Scoring and Folio PDF rendering passed with one jobfoundry.db.');
