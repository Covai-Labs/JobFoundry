import { createServer } from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.mjs';
import { openDb } from '../src/db/index.mjs';
import { saveUserResume } from '../src/resumes/resumes.mjs';

const VALID_RESUME = {
  basics: {
    name: 'Jane Doe',
    email: 'jane@example.com',
    label: 'Senior Platform Engineer',
  },
  work: [
    {
      name: 'TechCo',
      position: 'Staff Engineer',
      highlights: ['Scaled platform to 10M DAU'],
    },
  ],
  skills: [{ name: 'Backend', keywords: ['Node.js', 'Python', 'Go'] }],
};

test('copilot API endpoints in ingest', async (t) => {
  const artifactsDir = mkdtempSync(join(tmpdir(), 'jf-copilot-test-'));
  const db = openDb({ path: ':memory:' });
  const app = buildApp({
    db,
    apiKeys: ['test-api-key', 'legacy-fixture'],
    artifactsDir,
    serverUrl: 'http://localhost:8080',
    logger: false,
  });

  t.after(() => {
    rmSync(artifactsDir, { recursive: true, force: true });
  });

  db.prepare(
    'INSERT INTO users (id, email, password_hash, api_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('dev-user', 'dev@example.com', 'hash', 'test-api-key', 1000, 1000);

  // 1. GET prompt templates defaults
  const defaultsResp = await app.inject({
    method: 'GET',
    url: '/api/v1/settings/prompt-templates/defaults',
    headers: { authorization: 'Bearer test-api-key' },
  });
  assert.equal(defaultsResp.statusCode, 200);
  const defaultsData = JSON.parse(defaultsResp.payload);
  assert.equal(defaultsData.ok, true);
  assert.ok(defaultsData.defaults.copilot_system_prompt_template);
  assert.ok(defaultsData.defaults.copilot_outreach_prompt_template);
  assert.ok(defaultsData.defaults.copilot_qa_prompt_template);
  assert.ok(defaultsData.defaults.copilot_cover_letter_prompt_template);

  // 2. Insert a test job
  db.prepare(
    `
    INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
    VALUES ('job-copilot-1', 'Staff Distributed Systems Engineer', 'CloudCorp', 'https://example.com/job/1', 'linkedin', 'Looking for an engineer with high scale backend experience.', 1000, 1000)
  `
  ).run();

  db.prepare(
    `
    INSERT INTO user_jobs (user_id, job_id, status, created_at, updated_at)
    VALUES ('dev-user', 'job-copilot-1', 'discovered', 1000, 1000)
  `
  ).run();

  // 3. GET copilot data for job before anything generated (should return empty structure)
  const getCopilotResp = await app.inject({
    method: 'GET',
    url: '/api/v1/jobs/job-copilot-1/copilot',
    headers: { authorization: 'Bearer test-api-key' },
  });
  assert.equal(getCopilotResp.statusCode, 200);
  const copilotData = JSON.parse(getCopilotResp.payload);
  assert.equal(copilotData.ok, true);
  assert.equal(copilotData.data.outreach, null);
  assert.deepEqual(copilotData.data.qa_history, []);
  assert.equal(copilotData.data.cover_letter, null);

  const screen = (jobUrl, token = 'test-api-key') =>
    app.inject({
      method: 'POST',
      url: '/api/v1/jobs/job-copilot-1/copilot/screening',
      headers: { authorization: 'Bearer ' + token },
      payload: { question: 'Describe your experience', jobUrl },
    });
  assert.equal((await screen('https://example.com/job/1', 'invalid')).statusCode, 401);
  assert.equal((await screen('https://example.com/job/2')).statusCode, 409);
  assert.deepEqual((await screen('https://example.com/job/1')).json(), { answer: null });

  assert.equal((await screen('https://example.com/job/1', 'legacy-fixture')).statusCode, 200);
  db.prepare(
    'INSERT INTO users (id,email,password_hash,api_key,created_at,updated_at) VALUES (?,?,?,?,?,?)'
  ).run('other', 'other@example.org', 'hash', 'other-fixture', 1000, 1000);
  assert.equal((await screen('https://example.com/job/1', 'other-fixture')).statusCode, 404);

  // 4. Copilot requires active master resume
  const noResumeOutreach = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/job-copilot-1/copilot/outreach',
    headers: { authorization: 'Bearer test-api-key' },
    payload: { persona: 'recruiter' },
  });
  assert.equal(noResumeOutreach.statusCode, 400);
  assert.match(JSON.parse(noResumeOutreach.payload).error, /master resume/i);

  // 5. Add master resume for dev-user
  saveUserResume(db, {
    userId: 'dev-user',
    title: 'Master Resume',
    resumeJson: VALID_RESUME,
    setActive: true,
  });

  // Exercise the authenticated worker boundary without contacting an LLM.
  db.prepare('INSERT INTO user_settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)').run(
    'dev-user',
    'default_llm_api_key',
    JSON.stringify('fixture-only'),
    1000
  );
  const previousPort = process.env.TAILOR_PORT;
  let received;
  const worker = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received = JSON.parse(body);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ answer: '1' }));
  });
  await new Promise((resolve) => worker.listen(0, '127.0.0.1', resolve));
  try {
    process.env.TAILOR_PORT = String(worker.address().port);
    const draft = await screen('https://example.com/job/1');
    assert.equal(draft.statusCode, 200, draft.payload);
    assert.deepEqual(draft.json(), { answer: 'Scaled platform to 10M DAU' });
    assert.equal(received.company, 'CloudCorp');
    assert.equal(received.resume.basics, undefined);
    assert.equal(received.constraints, undefined);
    assert.equal(received.tailored_resume, undefined);
    const history = await app.inject({
      method: 'GET',
      url: '/api/v1/jobs/job-copilot-1/copilot',
      headers: { authorization: 'Bearer test-api-key' },
    });
    assert.deepEqual(history.json().data.qa_history, []);
  } finally {
    worker.close();
    if (previousPort === undefined) delete process.env.TAILOR_PORT;
    else process.env.TAILOR_PORT = previousPort;
  }

  // 6. QA requires question string
  const badQaResp = await app.inject({
    method: 'POST',
    url: '/api/v1/jobs/job-copilot-1/copilot/qa',
    headers: { authorization: 'Bearer test-api-key' },
    payload: { question: '' },
  });
  assert.equal(badQaResp.statusCode, 400);

  // 7. Non-existent job returns 404
  const missingJobResp = await app.inject({
    method: 'GET',
    url: '/api/v1/jobs/non-existent-id/copilot',
    headers: { authorization: 'Bearer test-api-key' },
  });
  assert.equal(missingJobResp.statusCode, 404);

  // 8. PUT /api/v1/jobs/:id/copilot/qa/:qaId and DELETE /api/v1/jobs/:id/copilot/qa/:qaId
  // Seed a QA item into the job's copilot file
  const jobDir = join(artifactsDir, 'dev-user', 'job-copilot-1');
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync(jobDir, { recursive: true });
  const testQaItem = {
    id: 'qa-item-123',
    question: 'Why this role?',
    answer: 'Initial drafted answer from LLM with schema warning',
    validation_warning: 'Formatted multiple answers from structured response.',
    created_at: 1000,
  };
  writeFileSync(
    join(jobDir, 'copilot.json'),
    JSON.stringify({ outreach: null, qa_history: [testQaItem], cover_letter: null }),
    'utf-8'
  );

  // Fetch and verify validation_warning is returned
  const getUpdatedResp = await app.inject({
    method: 'GET',
    url: '/api/v1/jobs/job-copilot-1/copilot',
    headers: { authorization: 'Bearer test-api-key' },
  });
  assert.equal(getUpdatedResp.statusCode, 200);
  const updatedData = JSON.parse(getUpdatedResp.payload);
  assert.equal(updatedData.data.qa_history.length, 1);
  assert.equal(
    updatedData.data.qa_history[0].validation_warning,
    'Formatted multiple answers from structured response.'
  );

  // Edit the QA answer
  const editResp = await app.inject({
    method: 'PUT',
    url: '/api/v1/jobs/job-copilot-1/copilot/qa/qa-item-123',
    headers: { authorization: 'Bearer test-api-key' },
    payload: { answer: 'Manually revised user answer' },
  });
  assert.equal(editResp.statusCode, 200);
  const editData = JSON.parse(editResp.payload);
  assert.equal(editData.ok, true);
  assert.equal(editData.qa.answer, 'Manually revised user answer');
  assert.equal(editData.qa.user_edited, true);

  // Delete the QA item
  const delResp = await app.inject({
    method: 'DELETE',
    url: '/api/v1/jobs/job-copilot-1/copilot/qa/qa-item-123',
    headers: { authorization: 'Bearer test-api-key' },
  });
  assert.equal(delResp.statusCode, 200);
  const delData = JSON.parse(delResp.payload);
  assert.equal(delData.ok, true);
  assert.equal(delData.qa_history.length, 0);
});
