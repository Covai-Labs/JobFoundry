import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TENANT_ID = process.env.MSSTORE_TENANT_ID;
const CLIENT_ID = process.env.MSSTORE_CLIENT_ID;
const CLIENT_SECRET = process.env.MSSTORE_CLIENT_SECRET;
const APP_ID = process.env.MSSTORE_APP_ID;
const MSIX_PATH = process.env.MSSTORE_MSIX_PATH || 'dist-msstore/*.msix';

const API_BASE = 'https://manage.devcenter.microsoft.com/v1.0/my/applications';

function resolveMsixPath(pattern) {
  if (fs.existsSync(pattern)) return pattern;
  const dir = path.dirname(pattern);
  const filenamePattern = path.basename(pattern);
  if (filenamePattern.includes('*') && fs.existsSync(dir)) {
    const regex = new RegExp(
      '^' + filenamePattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'
    );
    const match = fs.readdirSync(dir).find((file) => regex.test(file));
    if (match) return path.join(dir, match);
  }
  return pattern;
}

if (!TENANT_ID || !CLIENT_ID || !CLIENT_SECRET || !APP_ID) {
  console.warn(
    '[publish-msstore] Notice: MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID, MSSTORE_CLIENT_SECRET, or MSSTORE_APP_ID is not configured. Skipping Microsoft Store publish step.'
  );
  process.exit(0);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getAccessToken() {
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(TENANT_ID)}/oauth2/token`;
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    resource: 'https://manage.devcenter.microsoft.com',
  });
  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Azure AD token request failed (${res.status}): ${text}`);
  }
  const data = await res.json();
  if (!data.access_token) {
    throw new Error('Azure AD token response did not contain access_token.');
  }
  return data.access_token;
}

async function apiRequest(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Store API ${options.method || 'GET'} ${url} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

function zipMsix(msixPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msstore-'));
  const zipPath = path.join(tmpDir, 'submission.zip');
  execFileSync('zip', ['-j', zipPath, msixPath], { stdio: 'inherit' });
  return { tmpDir, zipPath };
}

async function publish() {
  const actualMsixPath = resolveMsixPath(MSIX_PATH);
  if (!fs.existsSync(actualMsixPath)) {
    throw new Error(`MSIX package not found at path: ${actualMsixPath}`);
  }
  const msixName = path.basename(actualMsixPath);
  const stat = fs.statSync(actualMsixPath);
  console.log(
    `[publish-msstore] Packaging ${msixName} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)...`
  );

  const token = await getAccessToken();
  const authHeaders = { Authorization: `Bearer ${token}` };

  // 1. Check for an existing pending draft submission and remove it if present.
  console.log('[publish-msstore] Checking application state in Partner Center...');
  const app = await apiRequest(`${API_BASE}/${encodeURIComponent(APP_ID)}`, {
    headers: authHeaders,
  });
  if (app?.pendingApplicationSubmission?.id) {
    const pendingId = app.pendingApplicationSubmission.id;
    console.log(`[publish-msstore] Deleting existing pending submission ${pendingId}...`);
    await apiRequest(
      `${API_BASE}/${encodeURIComponent(APP_ID)}/submissions/${encodeURIComponent(pendingId)}`,
      { method: 'DELETE', headers: authHeaders }
    );
  }

  // 2. Create a new submission cloned from the last published submission.
  console.log('[publish-msstore] Creating new Partner Center submission...');
  const submission = await apiRequest(`${API_BASE}/${encodeURIComponent(APP_ID)}/submissions`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
  });
  const submissionId = submission.id;
  const uploadUrl = submission.fileUploadUrl;
  if (!submissionId || !uploadUrl) {
    throw new Error('Create submission response missing id or fileUploadUrl.');
  }
  console.log(`[publish-msstore] Created submission ${submissionId}`);

  // 3. Zip the MSIX and upload it to the Azure Blob SAS URL.
  const { tmpDir, zipPath } = zipMsix(actualMsixPath);
  try {
    const zipBuffer = fs.readFileSync(zipPath);
    console.log(
      `[publish-msstore] Uploading ${msixName} archive (${(zipBuffer.length / (1024 * 1024)).toFixed(2)} MB)...`
    );
    const uploadRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'x-ms-blob-type': 'BlockBlob',
        'Content-Type': 'application/zip',
      },
      body: zipBuffer,
    });
    if (!uploadRes.ok) {
      const text = await uploadRes.text();
      throw new Error(`Blob upload failed (${uploadRes.status}): ${text}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 4. Mark old packages for deletion and register the newly uploaded MSIX.
  const existingPackages = Array.isArray(submission.applicationPackages)
    ? submission.applicationPackages.map((pkg) => ({ ...pkg, fileStatus: 'PendingDelete' }))
    : [];
  submission.applicationPackages = [
    ...existingPackages,
    {
      fileName: msixName,
      fileStatus: 'PendingUpload',
      minimumDirectXVersion: 'None',
      minimumSystemRam: 'None',
    },
  ];

  console.log('[publish-msstore] Updating submission package list...');
  await apiRequest(
    `${API_BASE}/${encodeURIComponent(APP_ID)}/submissions/${encodeURIComponent(submissionId)}`,
    {
      method: 'PUT',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify(submission),
    }
  );

  // 5. Commit the submission and poll briefly for ingestion/validation errors.
  console.log('[publish-msstore] Committing submission...');
  await apiRequest(
    `${API_BASE}/${encodeURIComponent(APP_ID)}/submissions/${encodeURIComponent(submissionId)}/commit`,
    { method: 'POST', headers: authHeaders }
  );

  const statusUrl = `${API_BASE}/${encodeURIComponent(APP_ID)}/submissions/${encodeURIComponent(submissionId)}/status`;
  for (let attempt = 1; attempt <= 12; attempt++) {
    await sleep(10000);
    const statusData = await apiRequest(statusUrl, { headers: authHeaders });
    const status = statusData?.status || 'Unknown';
    console.log(`[publish-msstore] Submission status (${attempt}/12): ${status}`);
    if (status === 'CommitFailed') {
      throw new Error(`Microsoft Store commit failed: ${JSON.stringify(statusData)}`);
    }
    if (status !== 'CommitStarted') {
      console.log(`[publish-msstore] Submission ${submissionId} handed off to Store (${status}).`);
      return;
    }
  }
  console.log(
    `[publish-msstore] Submission ${submissionId} committed; check Partner Center for certification progress.`
  );
}

publish().catch((err) => {
  console.error('[publish-msstore] Error:', err);
  process.exit(1);
});
