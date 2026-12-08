import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import {
  hydrate,
  autoConnect,
  scanNow,
  searchBoardsNow,
  verifyConnection,
  applyScanStateToUI,
} from '../src/entrypoints/popup/main.ts';
import { setScanState, resetScanState } from '../src/shared/scan-state.ts';

const EXT = resolve(import.meta.dirname, '..');
const HTML = readFileSync(resolve(EXT, 'src/entrypoints/popup/index.html'), 'utf8');

function setupDom() {
  const dom = new JSDOM(HTML, { url: 'https://jobfoundry.invalid/' });
  const doc = dom.window.document;
  return { doc };
}

test('popup exposes all required controls', () => {
  const { doc } = setupDom();
  for (const selector of [
    '#popup-conn-badge',
    '#capture-tab',
    '#scan-now',
    '#passive-mode',
    '#active-mode',
    '#status',
    '#open-options',
    '#open-ext-options',
    '#open-sidebar',
    '#open-dashboard',
  ]) {
    assert.ok(doc.querySelector(selector), `missing control: ${selector}`);
  }
});

test('values hydrate from getConfig on load', async () => {
  const { doc } = setupDom();
  const mockGetConfig = async () => ({
    serverUrl: 'http://localhost:8080',
    apiKey: 'topsecret',
    scanIntervalHours: 12,
    passiveMode: false,
    activeMode: true,
    fitThreshold: 80,
    activeModeDelayMs: 2000,
    portals: {},
  });

  await hydrate({ doc, getConfig: mockGetConfig });
  assert.equal(doc.querySelector('#popup-conn-badge').textContent.includes('Connected'), true);
  assert.equal(doc.querySelector('#passive-mode').checked, false);
  assert.equal(doc.querySelector('#active-mode').checked, true);
});

test('scan-now triggers scan and renders the returned status', async () => {
  const { doc } = setupDom();
  let sentType = null;
  const mockSendMessage = async (type) => {
    sentType = type;
    return { ok: true, scanned: 3 };
  };

  const res = await scanNow({ doc, sendMessage: mockSendMessage });
  assert.equal(sentType, 'popup:scanNow');
  assert.equal(res.ok, true);
  assert.match(doc.querySelector('#status').textContent, /Scan complete: 3 job/i);
});

test('scan-now renders an error status when the scan fails', async () => {
  const { doc } = setupDom();
  const mockSendMessage = async () => ({ ok: false, error: 'network error' });

  const res = await scanNow({ doc, sendMessage: mockSendMessage });
  assert.equal(res.ok, false);
  assert.match(doc.querySelector('#status').textContent, /Scan failed: network error/);
});

test('verifyConnection sets Connected and updates userEmail on 200 OK', async () => {
  const { doc } = setupDom();
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ user: { email: 'alice@example.com' } }),
  });

  const res = await verifyConnection({
    doc,
    config: { serverUrl: 'http://localhost:8080', apiKey: 'secret' },
    fetchImpl: mockFetch,
  });

  assert.equal(res.ok, true);
  assert.equal(doc.querySelector('#popup-conn-badge').textContent, '🟢 Connected');
  assert.equal(doc.querySelector('#user-email').textContent, 'alice@example.com');
});

test('verifyConnection sets Invalid API Key on 401', async () => {
  const { doc } = setupDom();
  const mockFetch = async () => ({
    ok: false,
    status: 401,
  });

  const res = await verifyConnection({
    doc,
    config: { serverUrl: 'http://localhost:8080', apiKey: 'badkey' },
    fetchImpl: mockFetch,
  });

  assert.equal(res.ok, false);
  assert.equal(doc.querySelector('#popup-conn-badge').textContent, '🔴 Invalid API Key');
});

test('applyScanStateToUI handles in-progress and completed states', () => {
  const { doc } = setupDom();
  const searchBtn = doc.querySelector('#search-boards-now');
  const scanBtn = doc.querySelector('#scan-now');
  const status = doc.querySelector('#status');

  // 1. inProgress search
  applyScanStateToUI(doc, {
    inProgress: true,
    type: 'search',
    statusMessage: 'Searching "Data Analyst" (1/5)...',
    totalFound: 3,
    newIngested: 0,
    droppedDedup: 0,
    errors: [],
  });
  assert.equal(searchBtn.disabled, true);
  assert.equal(searchBtn.textContent, '⏳ Searching Boards...');
  assert.equal(scanBtn.disabled, true);
  assert.equal(status.textContent, 'Searching "Data Analyst" (1/5)...');

  // 2. completed search
  applyScanStateToUI(doc, {
    inProgress: false,
    type: 'search',
    statusMessage: '✓ Search complete: 5 new job(s) ingested (12 found)',
    totalFound: 12,
    newIngested: 5,
    droppedDedup: 7,
    errors: [],
  });
  assert.equal(searchBtn.disabled, false);
  assert.equal(searchBtn.textContent, '🔍 Search Boards Only');
  assert.equal(scanBtn.disabled, false);
  assert.equal(status.textContent, '✓ Search complete: 5 new job(s) ingested (12 found)');
});

test('searchBoardsNow prompts user when positive keywords are empty', async () => {
  const { doc } = setupDom();
  const status = doc.querySelector('#status');

  const res = await searchBoardsNow({
    doc,
    sendMessage: async () => ({ ok: true }),
  });

  assert.equal(res.ok, false);
  assert.equal(res.error, 'No target role keywords configured');
  assert.ok(status.textContent.includes('No target keywords configured'));
  assert.ok(doc.querySelector('#link-setup-keywords'));
});

test('autoConnect keeps connected status even if stale scanState error exists', async () => {
  const { doc } = setupDom();
  const status = doc.querySelector('#status');
  const userEmail = doc.querySelector('#user-email');

  await setScanState({
    inProgress: false,
    type: 'search',
    statusMessage:
      'Search failed: Failed to ingest jobs to server: NetworkError when attempting to fetch resource.',
    errors: ['NetworkError when attempting to fetch resource.'],
  });

  try {
    const res = await autoConnect({
      doc,
      sendMessage: async () => ({ ok: true, email: 'alex@example.com' }),
    });
    assert.equal(res.ok, true);
    assert.equal(userEmail.textContent, 'alex@example.com');
    assert.equal(status.textContent, '✅ Connected as alex@example.com!');
  } finally {
    await resetScanState();
  }
});
