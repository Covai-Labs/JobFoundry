import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardGet } from '../src/shared/apply-client.ts';

test('keep dashboard credentials on the configured origin and reject unrecognized routes', async () => {
  const calls = [];
  const client = {
    getConfig: async () => ({ serverUrl: 'http://localhost:8080/base///', apiKey: 'test-key' }),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response();
    },
  };
  for (const path of [
    'https://example.org/jobs',
    '../jobs',
    'jobs/../artifacts/resume.pdf',
    'jobs/other',
  ]) {
    await assert.rejects(dashboardGet(path, undefined, client), /Unknown dashboard route/);
  }
  await dashboardGet('jobs', new URLSearchParams({ q: 'a&b' }), client);
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url.href, 'http://localhost:8080/base/api/v1/jobs?q=a%26b');
  assert.equal(options.redirect, 'error');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.headers.Authorization, 'Bearer test-key');
});
