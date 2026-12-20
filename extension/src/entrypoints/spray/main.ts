import { browser } from 'wxt/browser';
import { getConfig } from '../../shared/config.ts';
import { answerNamespace } from '../../shared/screening.ts';
import { inspect, scan, searchUrl, type Job, type Portal } from './portal.ts';

const form = document.querySelector('form')!;
const fields = document.querySelector('fieldset')!;
const list = document.querySelector('ol')!;
const dialog = document.querySelector('dialog')!;
const status = document.querySelector('#status')!;
const review = document.querySelector<HTMLButtonElement>('#review')!;
const pause = document.querySelector<HTMLButtonElement>('#pause')!;
const stop = document.querySelector<HTMLButtonElement>('#stop')!;
const wait = () => new Promise((resolve) => setTimeout(resolve, 500));
const jobs = new Map<string, { job: Job; box: HTMLInputElement; note: HTMLElement }>();
let stopped = false,
  paused = false;
let server = '',
  token = '',
  namespace = '';
let worker: number | undefined;
const channel = new BroadcastChannel('jf-spray-controls');
function controls() {
  pause.textContent = paused ? 'Resume' : 'Pause';
  channel.postMessage({ running: !stop.hidden, paused, message: status.textContent });
}
pause.onclick = () => {
  paused = !paused;
  controls();
};
stop.onclick = () => {
  stopped = true;
  paused = false;
  status.textContent = 'Stopping after any pending confirmation…';
  controls();
};
channel.onmessage = ({ data }) => {
  if (typeof data !== 'string' || stop.hidden) return;
  if (data === 'stop' && !stop.hidden) stop.click();
  if (data === 'pause' && !pause.hidden) pause.click();
  controls();
};
async function checkpoint() {
  while (paused && !stopped) await wait();
  if (stopped) throw new Error('Stopped.');
  const current = await getConfig();
  if (current.apiKey !== token || current.serverUrl !== server)
    throw new Error('Connection changed. Reopen Spray-n-Pray.');
}
async function tracker(job: Job, action: 'check' | 'confirmed') {
  const response = await fetch(server.replace(/\/+$/, '') + '/api/v1/spray/tracker', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ job, action }),
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  });
  if (!response.ok)
    throw new Error('Tracker unavailable. Check your connection and server version.');
  const result = await response.json();
  if (typeof result.known !== 'boolean') throw new Error('Unexpected Tracker response.');
  return result.known;
}
async function run(task: () => Promise<void>) {
  await navigator.locks.request('jf-spray', { ifAvailable: true }, async (lock) => {
    if (!lock) {
      status.textContent = 'Another Spray-n-Pray run is active.';
      return;
    }
    fields.disabled = true;
    review.hidden = true;
    stopped = paused = false;
    stop.hidden = pause.hidden = false;
    controls();
    try {
      await checkpoint();
      worker = (await browser.tabs.create({ url: 'about:blank', active: false })).id;
      if (worker === undefined) throw new Error('Could not open a work tab.');
      await browser.storage.session.set({ sprayWorker: worker });
      await task();
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : 'Stopped unexpectedly.';
    } finally {
      if (worker !== undefined) {
        const tab = await browser.tabs.get(worker).catch(() => null);
        if (tab?.url && /^(about:blank$|https:\/\/www\.(foundit\.in|naukri\.com)\/)/.test(tab.url))
          await browser.tabs.remove(worker).catch(() => {});
        worker = undefined;
      }
      await browser.storage.session.remove('sprayWorker');
      stop.hidden = pause.hidden = true;
      fields.disabled = false;
      controls();
    }
  });
}
async function visit(url: string) {
  await checkpoint();
  await browser.tabs.update(worker!, { url });
  for (let i = 0; i < 40; i++) {
    await wait();
    await checkpoint();
    const tab = await browser.tabs.get(worker!);
    if (tab.status === 'complete' && tab.url) {
      const current = new URL(tab.url);
      const target = new URL(url);
      if (current.origin === target.origin && current.pathname === target.pathname) return true;
    }
  }
  return false;
}
function clear() {
  jobs.clear();
  list.replaceChildren();
  review.hidden = true;
}
form.oninput = clear;
function add(job: Job) {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = jobs.size < limit;
  box.setAttribute('aria-label', 'Select ' + job.title + ' at ' + job.company);
  const link = document.createElement('a');
  link.href = job.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = job.title + ' · ' + job.company;
  const note = document.createElement('span');
  note.textContent = new URL(job.url).hostname.replace('www.', '');
  const row = document.createElement('li');
  row.append(box, link, note);
  list.append(row);
  jobs.set(job.key, { job, box, note });
}
let limit = 0;
form.onsubmit = (event) => {
  event.preventDefault();
  clear();
  const data = new FormData(form);
  const value = (key: string) =>
    String(data.get(key) ?? '')
      .trim()
      .toLowerCase();
  const title = value('role'),
    place = value('place');
  const exclude = value('exclude')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  limit = Number(value('limit'));
  const portals = data.getAll('portal') as Portal[];
  if (!portals.length || !/[a-z0-9]/.test(title)) {
    status.textContent = 'Enter a job title and choose at least one portal.';
    return;
  }
  void run(async () => {
    const empty: string[] = [];
    for (const portal of portals) {
      const seen = new Set<string>();
      for (let page = 1; page <= 5; page++) {
        status.textContent = 'Checking ' + portal + ' · page ' + page;
        controls();
        const url = searchUrl(portal, title, place, page);
        if (!(await visit(url))) break;
        let cards: Job[] = [];
        for (let n = 0; n < 10 && !cards.length; n++) {
          await checkpoint();
          cards =
            (
              await browser.scripting.executeScript({
                target: { tabId: worker! },
                func: scan,
                args: [url, n === 0],
              })
            )[0]?.result ?? [];
          if (!cards.length) await wait();
        }
        const fresh = cards.filter((job) => !seen.has(job.key));
        if (!fresh.length) break;
        for (const job of fresh) {
          seen.add(job.key);
          if (
            jobs.has(job.key) ||
            !job.title.toLowerCase().includes(title) ||
            exclude.some((word) => job.company.toLowerCase().includes(word))
          )
            continue;
          if (localStorage.getItem(namespace + job.key)) continue;
          await checkpoint();
          if (!(await tracker(job, 'check'))) add(job);
        }
        if (jobs.size >= limit) break;
      }
      if (!seen.size) empty.push(portal);
    }
    status.textContent =
      jobs.size +
      ' matches. Check up to ' +
      limit +
      ' jobs.' +
      (empty.length
        ? ' No verified listings on ' + empty.join(', ') + '. Check sign-in and filters.'
        : '');
    review.hidden = !jobs.size;
  });
};
function selected() {
  return [...jobs.values()].filter((j) => j.box.checked).slice(0, limit);
}
review.onclick = () => {
  const batch = selected();
  if ([...jobs.values()].filter((j) => j.box.checked).length > limit) {
    status.textContent = 'Select no more than ' + limit + ' jobs.';
    return;
  }
  if (!batch.length) {
    status.textContent = 'Select at least one job.';
    return;
  }
  document.querySelector('#summary')!.textContent =
    'Up to ' +
    batch.length +
    ' attempts, in the order shown. Unconfirmed clicks count towards the limit.';
  dialog.returnValue = 'cancel';
  dialog.showModal();
};
async function probe(job: Job, mode: 'check' | 'click' | 'verify') {
  return (
    await browser.scripting.executeScript({
      target: { tabId: worker! },
      func: inspect,
      args: [job, mode],
    })
  )[0]?.result;
}
dialog.onclose = () => {
  if (dialog.returnValue !== 'yes') return;
  dialog.returnValue = 'cancel';
  const batch = selected();
  for (const { box } of jobs.values()) box.disabled = true;
  void run(async () => {
    let attempts = 0,
      confirmed = 0;
    for (const { job, note } of batch) {
      await checkpoint();
      status.textContent = confirmed + ' confirmed · ' + attempts + ' attempts · ' + job.company;
      controls();
      const key = namespace + job.key;
      if (localStorage.getItem(key) || (await tracker(job, 'check'))) {
        note.textContent = 'Skipped duplicate';
        continue;
      }
      note.textContent = 'Checking…';
      if (!(await visit(job.url))) {
        note.textContent = 'Could not verify page';
        continue;
      }
      let state = await probe(job, 'check');
      for (let i = 0; i < 12 && state === 'waiting'; i++) {
        await wait();
        await checkpoint();
        state = await probe(job, 'check');
      }
      if (state !== 'ready') {
        note.textContent = state === 'waiting' ? 'No verified button' : state || 'Skipped';
        continue;
      }
      await checkpoint();
      if (stopped || paused) throw new Error('Stopped before submission.');
      // Persist BEFORE dispatch. Closing this page, navigation or a lost reply must never replay a click.
      localStorage.setItem(key, 'unconfirmed');
      note.textContent = 'Unconfirmed · check portal';
      attempts++;
      const result = await probe(job, 'click').catch(() => undefined);
      if (result && result !== 'ready') {
        localStorage.removeItem(key);
        note.textContent = result;
        attempts--;
        continue;
      }
      for (let i = 0; i < 24; i++) {
        await wait();
        const verdict = await probe(job, 'verify').catch(() => undefined);
        if (verdict === 'needs input') {
          note.textContent = 'Needs input · check portal';
          break;
        }
        if (verdict !== 'confirmed') continue;
        confirmed++;
        localStorage.setItem(key, 'confirmed');
        note.textContent = 'Applied · Tracker sync pending';
        await tracker(job, 'confirmed');
        note.textContent = 'Applied';
        break;
      }
    }
    status.textContent =
      (stopped ? 'Stopped. ' : 'Finished. ') + confirmed + ' confirmed · ' + attempts + ' attempts';
  });
};
async function init() {
  const config = await getConfig();
  if (!config.apiKey || !config.serverUrl) {
    status.textContent = 'Pair your extension with JobFoundry first.';
    return;
  }
  server = config.serverUrl;
  token = config.apiKey;
  namespace = 'spray:' + (await answerNamespace(server, token));
  document.querySelector('#account')!.textContent = 'Tracker · ' + (config.userEmail || server);
  fields.disabled = false;
  status.textContent = 'Preview first. Nothing is sent until you accept.';
}
void init().catch(() => {
  status.textContent = 'Could not read the extension connection.';
});
