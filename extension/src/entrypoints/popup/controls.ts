import './main.ts';
import './review.css';
import { browser } from 'wxt/browser';
import { getConfig } from '../../shared/config.ts';
import { sendMessage } from '../../shared/messaging.ts';
import { jobWarning, type TrackedJob } from '../../shared/apply-review.ts';
import reviewHtml from '../../shared/application-review.html?raw';
import type { inspectApplicationForm } from '../../content/apply/extract.ts';
import { checkApplicationFrame } from '../../shared/apply-frame.ts';

function control<T extends HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error('Missing application review control ' + selector);
  return node;
}

// Only parse the packaged template. Page and tracker strings use textContent.
const markup = new DOMParser().parseFromString(reviewHtml, 'text/html');
control('#application-review').replaceWith(...Array.from(markup.body.children));

const panel = control<HTMLDetailsElement>('#apply-review');
const picker = control<HTMLElement>('#apply-picker');
const select = control<HTMLSelectElement>('#apply-job');
const query = control<HTMLInputElement>('#apply-query');
const scan = control<HTMLButtonElement>('#apply-scan');
const message = control<HTMLElement>('#apply-message');
const warning = control<HTMLElement>('#apply-warning');
const list = control<HTMLUListElement>('#apply-fields');
let jobs: TrackedJob[] = [];
let generation = 0;
let searchId = 0;
let reviewedTab: number | undefined;

function reset(text: string) {
  generation++;
  reviewedTab = undefined;
  message.textContent = text;
  warning.textContent = '';
  list.replaceChildren();
  scan.disabled = false;
}

function clearJobs() {
  searchId++;
  jobs = [];
  select.replaceChildren();
  picker.hidden = true;
  reset('Search for a tracked job or review the form on its own.');
}

control('#apply-search').addEventListener('submit', (event) => {
  event.preventDefault();
  void searchJobs();
});

async function searchJobs() {
  clearJobs();
  const id = searchId;
  message.textContent = 'Searching tracked jobs…';
  try {
    const { serverUrl, apiKey } = await getConfig();
    if (id !== searchId) return;
    if (!serverUrl || !apiKey) {
      reset('Connect your dashboard to search tracked jobs.');
      return;
    }
    const params = new URLSearchParams({
      search: query.value.trim(),
      limit: '25',
      sort_by: 'updated_at',
    });
    const endpoint = new URL(serverUrl);
    const path = endpoint.pathname;
    let end = path.length;
    while (end && path[end - 1] === '/') end--;
    endpoint.pathname = path.slice(0, end) + '/api/v1/jobs';
    endpoint.search = params.toString();
    const response = await fetch(endpoint, {
      headers: { Authorization: 'Bearer ' + apiKey },
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Job search failed with HTTP ' + response.status);
    const data = await response.json();
    if (id !== searchId) return;
    jobs = data.jobs.map(({ id, title, company, status, url }: TrackedJob) => ({
      id,
      title,
      company,
      status,
      url,
    }));
    if (!jobs.length) {
      reset('No tracked jobs found. Try another title or company.');
      return;
    }
    select.add(new Option('Choose a job', ''));
    for (const job of jobs)
      select.add(new Option(job.title + ' · ' + job.company + ' (' + job.status + ')', job.id));
    picker.hidden = false;
    reset(
      data.total > jobs.length
        ? 'Showing 25 recent matches. Refine your search to see more.'
        : 'Choose a job to check against this tab.'
    );
  } catch {
    if (id === searchId) reset('Could not load tracked jobs. Check your dashboard connection.');
  }
}

select.addEventListener('change', () => {
  reset('Review the active tab to compare this job.');
});
query.addEventListener('input', clearJobs);
browser.storage.onChanged.addListener((changes) => {
  if (changes['jobfoundry-config']) clearJobs();
});
panel.addEventListener('toggle', () => {
  if (!panel.open) clearJobs();
});
function invalidate() {
  if (reviewedTab !== undefined || scan.disabled)
    reset('Page changed. Review the current tab again.');
}
browser.tabs.onActivated.addListener(invalidate);
browser.tabs.onUpdated.addListener((id, change) => {
  if (id === reviewedTab && (change.url || change.status === 'loading')) invalidate();
});

type ApplicationForm = NonNullable<Awaited<ReturnType<typeof inspectApplicationForm>>>;

async function inspectFrames(tabId: number, request: number): Promise<ApplicationForm | undefined> {
  // Discover the actual ATS frame after redirects. No page text or stored job data is injected.
  const frames = await browser.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: checkApplicationFrame,
  });
  if (request !== generation) return;
  if (frames.some((frame) => frame.result === 'login')) {
    reset('Sign in on the employer site, then review again.');
    return;
  }
  if (frames.some((frame) => frame.result === 'captcha')) {
    reset('Complete the CAPTCHA yourself, then review again.');
    return;
  }
  let match: ApplicationForm | undefined;
  for (const { frameId, result } of frames) {
    if (result !== 'application') continue;
    const form = await sendMessage('content:inspectApplicationForm', undefined, {
      tabId,
      frameId,
    }).catch(() => null);
    if (request !== generation) return;
    if (!form?.fields.length) continue;
    if (match) {
      reset('Multiple forms found. Open the intended form in its own tab.');
      return;
    }
    match = form;
  }
  if (!match)
    reset(
      'No accessible application form found. Open the Greenhouse, Lever or Ashby form directly and try again.'
    );
  return match;
}

function renderReview(form: ApplicationForm) {
  const job = jobs.find((item) => item.id === select.value);
  warning.textContent = job
    ? jobWarning(job, form.key)
    : 'No tracked job selected. Posting identity is unverified.';
  const missing = form.fields.filter((f) => f.state === 'Missing').length;
  const remaining =
    missing === 1 ? '1 required field is blank.' : `${missing} required fields are blank.`;
  message.textContent = `${form.host} · ${form.fields.length} ${form.fields.length === 1 ? 'field' : 'fields'}. ${remaining} Review again after edits or step changes.`;
  for (const field of form.fields) {
    const row = document.createElement('li');
    const status = document.createElement('span');
    status.textContent = [
      field.required ? 'Required' : '',
      field.state,
      field.sensitive ? 'Personal answer' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    row.append(field.label || 'Unlabeled ' + field.type, status);
    list.append(row);
  }
}

async function inspect() {
  searchId++;
  reset('Checking the current form…');
  const request = generation;
  scan.disabled = true;
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (request !== generation) return;
    if (!tab?.id || !tab.url?.startsWith('https://')) {
      reset('Open a supported HTTPS application form first.');
      return;
    }
    const tabId = tab.id;
    reviewedTab = tabId;
    const form = await inspectFrames(tabId, request);
    if (request === generation && form) renderReview(form);
  } catch {
    if (request === generation)
      reset('This page cannot be inspected. Open the application directly or reload the tab.');
  } finally {
    if (request === generation) scan.disabled = false;
  }
}
scan.addEventListener('click', () => {
  void inspect();
});
