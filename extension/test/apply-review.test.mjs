import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jobWarning, postingKey } from '../src/shared/apply-review.ts';

test('matching job links ignore tracking and preserve tenant and role identity', () => {
  for (const [posting, application] of [
    [
      'https://job-boards.greenhouse.io/acme/jobs/123?src=x',
      'https://boards.greenhouse.io/embed/job_app?token=123&for=acme',
    ],
    ['https://jobs.lever.co/acme/123', 'https://jobs.lever.co/acme/123/apply?ref=ad'],
    ['https://jobs.ashbyhq.com/acme/123', 'https://jobs.ashbyhq.com/acme/123/application/'],
  ]) {
    const key = postingKey(application);
    assert.ok(key);
    const job = { url: posting, status: 'tailored' };
    assert.equal(jobWarning(job, key), '');
    assert.match(jobWarning({ ...job, status: 'applied' }, key), /Already/);
    assert.match(jobWarning(job, postingKey(application.replace('123', '124'))), /Different/);
    assert.match(jobWarning(job, postingKey(application.replace('acme', 'other'))), /Different/);
  }
});

test('unknown sites, incomplete URLs and unrelated handoffs never verify a match', () => {
  for (const raw of [
    '',
    'https://jobs.lever.co.evil.invalid/a/b',
    'http://jobs.lever.co/acme/123',
    'https://jobs.ashbyhq.com/acme',
    'https://boards.greenhouse.io/embed/job_app?for=acme',
  ]) {
    assert.equal(postingKey(raw), null);
    assert.match(jobWarning({ url: raw }, 'jobs.lever.co/acme/123'), /Cannot verify/);
  }
});
