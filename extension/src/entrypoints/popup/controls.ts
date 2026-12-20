import './main.ts';
import './review.css';
import { browser } from 'wxt/browser';
import { getConfig } from '../../shared/config.ts';
import { sendMessage } from '../../shared/messaging.ts';
import { jobWarning, type TrackedJob } from '../../shared/apply-review.ts';
import { createReviewControls } from './review-controls.ts';
import { dashboardGet } from '../../shared/apply-client.ts';
import { answerNamespace } from '../../shared/screening.ts';
import { answerLibrary, offerScreening } from './screening.ts';
import { offerFill } from './fill-plan.ts';
import { renderSubmissionPanel } from './submission.ts';
import { SubmissionSessionState } from '../../shared/apply-submission.ts';
import type { ApplicationForm, ApprovedField } from '../../shared/apply-plan.ts';
import { checkApplicationFrame } from '../../shared/apply-frame.ts';

const { panel, search, picker, select, query, scan, message, warning, list } =
  createReviewControls();
const plan = document.createElement('div');
list.after(plan);
const clearLibrary = answerLibrary(panel);
const session = new SubmissionSessionState();
let jobs: (TrackedJob & { namespace: string })[] = [];
let generation = 0;
let searchId = 0;
let reviewedTab: number | undefined;

function reset(text: string) {
  generation++;
  reviewedTab = undefined;
  message.textContent = text;
  warning.textContent = '';
  list.replaceChildren();
  plan.replaceChildren();
  plan.inert = false;
  scan.disabled = false;
}

function clearJobs() {
  searchId++;
  jobs = [];
  session.selectJob(null);
  select.replaceChildren();
  picker.hidden = true;
  reset('Search for a tracked job or review the form on its own.');
}

search.addEventListener('submit', (event) => {
  event.preventDefault();
  void searchJobs();
});

async function searchJobs() {
  clearJobs();
  const id = searchId;
  message.textContent = 'Searching tracked jobs…';
  try {
    const config = getConfig();
    const { serverUrl, apiKey } = await config;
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
    const namespace = await answerNamespace(serverUrl, apiKey);
    const response = await dashboardGet('jobs', params, { getConfig: () => config });
    const data = await response.json();
    if (id !== searchId) return;
    jobs = data.jobs.map(({ id, title, company, status, url }: TrackedJob) => ({
      id,
      namespace,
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
  const selected = jobs.find((item) => item.id === select.value);
  session.selectJob(selected?.id ?? null);
  reset('Review the active tab to compare this job.');
  if (selected) {
    renderSubmissionPanel(plan, {
      job: selected,
      session,
    });
  }
});
query.addEventListener('input', clearJobs);
browser.storage.onChanged.addListener((changes) => {
  if (changes['jobfoundry-config']) {
    clearLibrary();
    clearJobs();
  }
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

type ReviewedForm = ApplicationForm & { frameId: number; tabId: number };

async function inspectFrames(tabId: number, request: number): Promise<ReviewedForm | undefined> {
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
  let match: ReviewedForm | undefined;
  for (const { frameId, result } of frames) {
    if (result !== 'application') continue;
    const form = await sendMessage('content:inspectApplicationForm', undefined, {
      tabId,
      frameId,
    });
    if (request !== generation) return;
    if (!form?.fields.length) continue;
    if (match) {
      reset('Multiple forms found. Open the intended form in its own tab.');
      return;
    }
    match = { ...form, tabId, frameId };
  }
  if (!match) return;
  return match;
}

function renderReview(form: ReviewedForm) {
  const job = jobs.find((item) => item.id === select.value);
  warning.textContent = job
    ? jobWarning(job, form.key)
    : 'No tracked job selected. Posting identity is unverified.';
  if (job && !warning.textContent) {
    const request = generation;
    const screening = offerScreening(plan, job, form, () => recheck(form, request));
    screening?.insert.addEventListener('click', () => {
      const snap = screening.snapshot();
      const fields = screening.approved();
      if (!fields.length) return;
      void confirmFill(form, request, fields, (filledIds) => {
        const filledSet = new Set(filledIds);
        const verifiedApproved = [];
        const unverifiedDrafts = [...snap.drafts];
        for (const item of snap.approved) {
          const matchingField = fields.find((f) => f.label === item.question);
          if (matchingField && filledSet.has(matchingField.id)) {
            verifiedApproved.push(item);
          } else {
            unverifiedDrafts.push({ ...item, source: 'draft' });
          }
        }
        session.recordAnswers(verifiedApproved, unverifiedDrafts);
      });
    });
    const preview = offerFill(plan, job, form);
    preview.apply.addEventListener(
      'click',
      () => {
        const { fields, cv } = preview.takeSelection();
        if (!fields.length) return;
        void confirmFill(form, request, fields, (filledIds) => {
          if (cv && filledIds.includes(cv.fieldId)) {
            session.setCv(cv.version, cv.label);
          }
        });
      },
      { once: true }
    );
    renderSubmissionPanel(plan, {
      job,
      session,
    });
  }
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

async function recheck(previous: ReviewedForm, request: number) {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (request !== generation) return;
  if (tab?.id !== previous.tabId) {
    reset('Tab changed. Review again.');
    return;
  }
  const form = await inspectFrames(previous.tabId, request);
  if (request !== generation) return;
  if (!form) {
    reset('No accessible application form found. Review again.');
    return;
  }
  if (
    form.documentKey !== previous.documentKey ||
    form.frameId !== previous.frameId ||
    form.key !== previous.key
  ) {
    reset('Application changed. Review again.');
    return;
  }
  return form;
}

async function confirmFill(
  previous: ReviewedForm,
  request: number,
  fields: ApprovedField[],
  onVerified?: (filledIds: string[]) => void
) {
  if (request !== generation || scan.disabled) return;
  scan.disabled = true;
  plan.inert = true;
  try {
    const form = await recheck(previous, request);
    if (!form || request !== generation) return;
    const filled = await sendMessage(
      'content:fillApproved',
      { key: form.key, documentKey: form.documentKey, fields },
      { tabId: form.tabId, frameId: form.frameId }
    );
    if (request !== generation) return;
    onVerified?.(filled);
    const skipped = fields
      .filter((field) => !filled.includes(field.id))
      .map((field) => field.label);
    reset(
      `Verified ${filled.length} of ${fields.length} selected fields. Check the employer form before submitting.`
    );
    if (skipped.length) warning.textContent = 'Check or complete manually — ' + skipped.join(', ');
  } catch {
    if (request === generation)
      reset('Could not verify autofill. Check the form and attach the PDF manually if needed.');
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
    if (request !== generation) return;
    if (form) {
      renderReview(form);
      return;
    }
    const job = jobs.find((item) => item.id === select.value);
    if (job) {
      const status = await sendMessage('content:inspectSubmissionStatus', undefined, {
        tabId,
      }).catch(() => null);
      if (request !== generation) return;
      if (status) {
        message.textContent = status.reason;
        renderSubmissionPanel(plan, {
          job,
          session,
          detection: status,
        });
        return;
      }
    }
    reset(
      'No accessible application form found. Open the Greenhouse, Lever or Ashby form directly and try again.'
    );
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

// Only an active Labs workspace responds. No stored permission to start a run.
if (typeof BroadcastChannel !== 'undefined') {
  const spray = new BroadcastChannel('jf-spray-controls');
  const bar = document.createElement('div');
  bar.hidden = true;
  document.querySelector('.popup')?.prepend(bar);
  spray.onmessage = ({ data }) => {
    if (typeof data !== 'object' || !data) return;
    bar.hidden = !data.running;
    bar.textContent = 'Spray-n-Pray · ' + data.message;
    for (const [label, action] of [
      [data.paused ? 'Resume' : 'Pause', 'pause'],
      ['Stop', 'stop'],
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'footer-link';
      button.textContent = label;
      button.onclick = () => {
        spray.postMessage(action);
      };
      bar.append(button);
    }
  };
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.sprayWorker && !changes.sprayWorker.newValue)
      bar.hidden = true;
  });
  spray.postMessage('status');
}
