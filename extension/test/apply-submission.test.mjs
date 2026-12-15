import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSubmissionSnapshot,
  detectSubmissionState,
  SubmissionSessionState,
} from '../src/shared/apply-submission.ts';
import {
  confirmApplication,
  getApplication,
  updateApplication,
} from '../src/shared/apply-client.ts';

test('detectSubmissionState confirms only clear portal success signals without forms or errors', () => {
  // Greenhouse confirmation
  assert.equal(
    detectSubmissionState({
      url: 'https://boards.greenhouse.io/acme/jobs/123/confirmation',
      text: 'Thank you for applying to Acme. Your application has been submitted.',
      hasApplicationForm: false,
      hasSubmitControl: false,
      validationErrors: [],
      confirmationSelectorsMatched: true,
    }).state,
    'confirmed'
  );

  // Lever confirmation
  assert.equal(
    detectSubmissionState({
      url: 'https://jobs.lever.co/acme/123/thanks',
      text: "We've received your application!",
      hasApplicationForm: false,
      hasSubmitControl: false,
      validationErrors: [],
    }).state,
    'confirmed'
  );

  // Ashby confirmation
  assert.equal(
    detectSubmissionState({
      url: 'https://jobs.ashbyhq.com/acme/123/application',
      text: 'Application submitted. Thank you for applying.',
      hasApplicationForm: false,
      hasSubmitControl: false,
      validationErrors: [],
    }).state,
    'confirmed'
  );
});

test('click, navigation, or filled form alone is insufficient for confirmation', () => {
  // Navigation to /confirmation without confirmation text -> ambiguous
  assert.equal(
    detectSubmissionState({
      url: 'https://boards.greenhouse.io/acme/jobs/123/confirmation',
      text: 'Loading...',
      hasApplicationForm: false,
      hasSubmitControl: false,
      validationErrors: [],
    }).state,
    'ambiguous'
  );

  // Filled form still open -> form_open (even if confirmation-like words appear)
  assert.equal(
    detectSubmissionState({
      url: 'https://jobs.lever.co/acme/123/apply',
      text: 'Thank you for applying. Submit your application below.',
      hasApplicationForm: true,
      hasSubmitControl: true,
      validationErrors: [],
    }).state,
    'form_open'
  );

  // Unrecognized / external site -> ambiguous (requires manual confirmation)
  assert.equal(
    detectSubmissionState({
      url: 'https://careers.example.com/thanks',
      text: 'Thank you for applying!',
      hasApplicationForm: false,
      hasSubmitControl: false,
      validationErrors: [],
    }).state,
    'ambiguous'
  );
});

test('validation errors block confirmation even when URL or text changed', () => {
  const result = detectSubmissionState({
    url: 'https://boards.greenhouse.io/acme/jobs/123/confirmation',
    text: 'Thank you for applying, but there was a problem: Email is required.',
    hasApplicationForm: false,
    hasSubmitControl: false,
    validationErrors: ['Email is required'],
  });
  assert.equal(result.state, 'validation_error');
});

test('buildSubmissionSnapshot distinguishes submitted answers from drafts and sets follow-up', () => {
  const confirmedAt = 1765800000000;
  const payload = buildSubmissionSnapshot({
    approvedAnswers: [{ question: 'Why Acme?', answer: 'Built scalable APIs.', source: 'saved' }],
    draftAnswers: [{ question: 'Extra info', answer: 'Unapproved draft', source: 'draft' }],
    cvVersion: 'abc123',
    cvLabel: 'resume.pdf · abc123',
    confirmedAt,
    source: 'extension',
    followUpDays: 7,
    followUpNote: 'Ping recruiter',
  });

  assert.equal(payload.confirmedAt, confirmedAt);
  assert.equal(payload.cvVersion, 'abc123');
  assert.equal(payload.followUpAt, confirmedAt + 7 * 24 * 60 * 60 * 1000);
  assert.equal(payload.answers.length, 2);
  assert.deepEqual(payload.answers[0], {
    question: 'Why Acme?',
    answer: 'Built scalable APIs.',
    status: 'submitted',
    source: 'saved',
  });
  assert.deepEqual(payload.answers[1], {
    question: 'Extra info',
    answer: 'Unapproved draft',
    status: 'draft',
    source: 'draft',
  });
});

test('SubmissionSessionState isolates job switches and prevents duplicate submissions on retry', () => {
  const session = new SubmissionSessionState();
  session.selectJob('job-1');
  session.setCv('v1', 'resume.pdf · v1');
  session.recordAnswers(
    [{ question: 'Q1', answer: 'Approved A1', source: 'saved' }],
    [{ question: 'Q2', answer: 'Draft A2', source: 'draft' }]
  );

  const payload = buildSubmissionSnapshot({
    approvedAnswers: session.currentAnswers().approved,
    draftAnswers: session.currentAnswers().drafts,
    ...session.currentCv(),
    confirmedAt: 1765800000000,
  });
  const key = session.dedupeKey('job-1', payload);
  assert.equal(session.hasSubmitted(key), false);
  session.markSubmitted(key);
  assert.equal(session.hasSubmitted(key), true);

  // Switching to job-2 clears job-1 CV and answers completely
  session.selectJob('job-2');
  assert.deepEqual(session.currentCv(), { cvVersion: null, cvLabel: null });
  assert.deepEqual(session.currentAnswers(), { approved: [], drafts: [] });
});

test('apply-client application endpoints validate job IDs and send credentials only to configured origin', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: url.toString(), method: init.method, body: init.body });
    return new Response(JSON.stringify({ ok: true, application: { id: 'sub-1' } }), {
      status: 200,
    });
  };
  const getConfig = async () => ({ serverUrl: 'https://jf.example', apiKey: 'secret-key' });

  await confirmApplication(
    'job_123',
    buildSubmissionSnapshot({ approvedAnswers: [], confirmedAt: 1765800000000, source: 'manual' }),
    { getConfig, fetchImpl }
  );
  await getApplication('job_123', { getConfig, fetchImpl });
  await updateApplication('job_123', { cvVersion: 'v2' }, { getConfig, fetchImpl });

  assert.equal(calls.length, 3);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://jf.example/api/v1/jobs/job_123/application');
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[2].method, 'PATCH');

  await assert.rejects(() => getApplication('../evil', { getConfig, fetchImpl }), /Invalid job/);
});
