import { boards, scanBoard, inspectBoard } from './boards.ts';
import { browser } from 'wxt/browser';
import { getConfig } from '../../shared/config.ts';
import { answerNamespace } from '../../shared/screening.ts';
import { inspect, scan, searchUrl, type Job, type Portal } from './portal.ts';

function element<T extends HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error('Missing workspace element ' + selector);
  return node;
}
const form = element<HTMLFormElement>('form');
const fields = element<HTMLFieldSetElement>('fieldset');
const list = element<HTMLOListElement>('ol');
const dialog = element<HTMLDialogElement>('dialog');
const status = element('#status');
const review = element<HTMLButtonElement>('#review');
const pause = element<HTMLButtonElement>('#pause');
const stop = element<HTMLButtonElement>('#stop');
const wait = () => new Promise((resolve) => setTimeout(resolve, 500));
interface Selection {
  job: Job;
  box: HTMLInputElement;
  note: HTMLElement;
}
const jobs = new Map<string, Selection>();
let stopped = false,
  paused = false;
let server = '',
  token = '',
  namespace = '';
let worker: number | undefined;
function workTab() {
  if (worker === undefined) throw new Error('Missing work tab');
  return worker;
}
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
  if (data === 'stop') stop.click();
  if (data === 'pause' && !pause.hidden) pause.click();
  controls();
};
function verifyConnection(current: Awaited<ReturnType<typeof getConfig>>) {
  if (current.apiKey !== token || current.serverUrl !== server)
    throw new Error('Connection changed. Reopen Spray-n-Pray.');
  if (stopped) throw new Error('Stopped.');
}
function checkpoint(): Promise<void> {
  if (paused && !stopped) return wait().then(checkpoint);
  return getConfig().then(
    (current) => {
      verifyConnection(current);
      if (paused) return checkpoint();
    },
    (cause: unknown) => {
      throw new Error('Unable to verify the connection. Reopen Spray-n-Pray.', { cause });
    }
  );
}
async function tracker(job: Job, action: 'check' | 'confirmed') {
  try {
    const response = await fetch(server.replace(/\/+$/, '') + '/api/v1/spray/tracker', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job: {
          title: job.title,
          company: job.company,
          confirmedAt: job.confirmedAt,
          url: job.url,
          key: job.key,
        },
        action,
      }),
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error('Tracker returned ' + response.status);
    const result = await response.json();
    if (typeof result.known !== 'boolean' || (action === 'confirmed' && result.recorded !== true))
      throw new Error('Tracker did not acknowledge this application.');
    return {
      known: Boolean(result.known),
      trackerStatus: typeof result.trackerStatus === 'string' ? result.trackerStatus : 'applied',
    };
  } catch (error) {
    throw new Error('Tracker unavailable. Check your connection and server version.', {
      cause: error,
    });
  }
}
// A portal click and a Tracker write have separate lifetimes. Never replay the click.
function deliver(job: Job) {
  return tracker(job, 'confirmed')
    .then(({ trackerStatus }) => {
      localStorage.setItem(namespace + job.key, 'confirmed');
      return trackerStatus;
    })
    .catch(() => null);
}
async function retryPending() {
  let pending = 0;
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(namespace)) continue;
    const raw = localStorage.getItem(key);
    if (!raw?.startsWith('{')) continue;
    const job: Job = JSON.parse(raw);
    if (key === namespace + job.key && !(await deliver(job))) pending++;
  }
  return pending;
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
      const owner = (await browser.tabs.getCurrent())?.id;
      if (owner === undefined) throw new Error('Missing workspace tab');
      await browser.storage.session.set({ sprayWorker: { owner, tab: worker } });
      await task();
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : 'Stopped unexpectedly.';
    } finally {
      if (worker !== undefined) {
        const tab = await browser.tabs.get(worker).catch(() => null);
        if (
          tab?.url &&
          (tab.url === 'about:blank' ||
            [
              'www.foundit.in',
              'www.naukri.com',
              'smartapply.indeed.com',
              ...Object.values(boards),
            ].includes(new URL(tab.url).hostname))
        )
          await browser.tabs.remove(worker).catch(() => undefined);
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
  await browser.tabs.update(workTab(), { url });
  for (let i = 0; i < 40; i++) {
    await wait();
    await checkpoint();
    const tab = await browser.tabs.get(workTab());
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
  note.textContent = new URL(job.url).hostname.replace('www.', '') + ' · ' + job.account;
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
          const target = { tabId: workTab() };
          if (portal in boards) {
            cards =
              (
                await browser.scripting.executeScript({
                  target,
                  func: scanBoard,
                  args: [url, place],
                })
              )[0]?.result ?? [];
          } else {
            cards =
              (
                await browser.scripting.executeScript({ target, func: scan, args: [url, n === 0] })
              )[0]?.result ?? [];
          }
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
          if (!(await tracker(job, 'check')).known) add(job);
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
        ? ' No verified listings on ' +
          empty.join(', ') +
          '. Check sign-in, account visibility and filters.'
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
  element('#summary').textContent =
    'Up to ' +
    batch.length +
    ' attempts, in the order shown. Unconfirmed clicks count towards the limit.';
  const accounts = new Set(batch.map(({ job }) => new URL(job.url).hostname + ' · ' + job.account));
  element('#summary').append(' Accounts: ' + [...accounts].join(', '));
  dialog.returnValue = 'cancel';
  dialog.showModal();
};
async function probe(job: Job, mode: 'check' | 'click' | 'verify' | 'submit' | 'continue') {
  if (Object.values(boards).includes(new URL(job.url).hostname)) {
    return (
      await browser.scripting.executeScript({
        target: { tabId: workTab() },
        func: inspectBoard,
        args: [job, mode],
      })
    )[0]?.result;
  }
  if (mode === 'submit' || mode === 'continue') return 'needs input';

  return (
    await browser.scripting.executeScript({
      target: { tabId: workTab() },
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
      if (localStorage.getItem(key) !== null || (await tracker(job, 'check')).known) {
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
      if (state === 'account changed')
        throw new Error('Portal account changed or could not be verified. Preview again.');
      if (state !== 'ready') {
        note.textContent = state === 'waiting' ? 'No verified button' : (state ?? 'Skipped');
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
        if (result === 'account changed') throw new Error('Portal account changed. Preview again.');
        continue;
      }
      let submitted = false;
      const steps = new Set<string>();
      for (let i = 0; i < 24; i++) {
        await wait();
        const verdict = await probe(job, 'verify').catch(() => undefined);
        if (verdict === 'account changed')
          throw new Error('Portal account changed. Check the last application before continuing.');
        if (!submitted && (verdict === 'review' || verdict === 'next')) {
          await checkpoint();
          if (verdict === 'review') {
            // Reserve the one final submission before dispatch, even if navigation loses the reply.
            submitted = true;
            await probe(job, 'submit').catch(() => undefined);
          } else {
            const step = (await browser.tabs.get(workTab())).url;
            if (!step || steps.has(step) || steps.size >= 4) continue;
            steps.add(step);
            await checkpoint();
            await probe(job, 'continue').catch(() => undefined);
          }
          continue;
        }
        if (verdict === 'needs input') {
          note.textContent = 'Needs input · check portal';
          break;
        }
        if (verdict !== 'confirmed') continue;
        confirmed++;
        job.confirmedAt = Date.now();
        localStorage.setItem(
          key,
          JSON.stringify({
            key: job.key,
            url: job.url,
            title: job.title,
            company: job.company,
            confirmedAt: job.confirmedAt,
          })
        );
        note.textContent = 'Applied · Tracker sync pending';
        const saved = await deliver(job);
        if (saved)
          note.textContent = saved === 'applied' ? 'Applied' : 'Applied · Tracker kept ' + saved;
        else note.textContent = 'Applied · reopen to retry Tracker sync';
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
  const email = config.userEmail?.trim();
  element('#account').textContent = 'Tracker · ' + (email ? email : server);
  const pending = await retryPending();
  fields.disabled = false;
  status.textContent = pending
    ? pending + ' pending Tracker writes. Reopen to retry.'
    : 'Preview first. No applications until you accept.';
}
void init().catch(() => {
  status.textContent = 'Could not read the extension connection.';
});
