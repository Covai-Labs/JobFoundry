import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [baseUrl, dataDir] = process.argv.slice(2);
assert.ok(baseUrl && dataDir, 'Usage: node scripts/smoke-worker.mjs <base-url> <data-dir>');

async function request(path, { body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(new URL(path, baseUrl), {
    method: body === undefined ? 'GET' : 'POST',
    body: JSON.stringify(body),
    headers,
    signal: AbortSignal.timeout(65_000),
  });
  if (!response.ok) {
    throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
  }
  return response;
}

async function waitFor(check, message, timeout) {
  const deadline = Date.now() + timeout;
  do {
    if (await check()) return;
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error(message);
}

await waitFor(
  async () => {
    try {
      const response = await fetch(new URL('/health', baseUrl), {
        signal: AbortSignal.timeout(1000),
      });
      return response.ok && (await response.json()).ok === true;
    } catch {
      return false;
    }
  },
  'JobFoundry did not become healthy',
  120_000
);

const registration = await request('/api/v1/auth/register', {
  body: {
    email: 'worker-smoke@example.com',
    password: 'jobfoundry-smoke-test-password',
    name: 'Smoke Candidate',
  },
});
const { token, user } = await registration.json();
await request('/api/v1/resumes', {
  token,
  body: {
    title: 'Smoke Resume',
    resumeJson: {
      basics: { name: 'Smoke Candidate', label: 'Software Engineer' },
      skills: [{ name: 'Engineering', keywords: ['JavaScript', 'SQLite'] }],
    },
  },
});
const ingest = await request('/api/v1/jobs/ingest', {
  token: user.apiKey,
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

await waitFor(
  async () => {
    const score = await request(`/api/v1/jobs/${ids[0]}/score`, { body: {}, token });
    const { job } = await score.json();
    return job.fit_score === 80 && job.status === 'rejected_by_score';
  },
  'The packaged worker did not score the job using the stub provider',
  15_000
);

const preview = await request('/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-folio', {
  token,
});
assert.equal(preview.headers.get('content-type'), 'application/pdf');
const pdf = Buffer.from(await preview.arrayBuffer());
assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');

const entries = await readdir(dataDir, { recursive: true });
assert.deepEqual(
  entries.filter((name) => /\.(db|sqlite3?)$/i.test(name)),
  ['jobfoundry.db']
);
assert.ok(
  !entries.includes('jobs'),
  `Unexpected artifact staging directory: ${join(dataDir, 'jobs')}`
);
console.log('Scoring and Folio PDF rendering passed with one jobfoundry.db.');
