import { getConfig } from '../../shared/config.ts';
import {
  eligibleFields,
  maxPdfBytes,
  suggestions,
  validPdf,
  type ApplicationForm,
  type ApprovedField,
  type Basics,
} from '../../shared/apply-plan.ts';
import type { TrackedJob } from '../../shared/apply-review.ts';

function dashboardEndpoint(serverUrl: string, path: string, query?: URLSearchParams) {
  if (
    path !== 'jobs' &&
    path !== 'resumes/active' &&
    !/^jobs\/[a-zA-Z0-9_-]+\/artifacts\/resume\.pdf$/.test(path)
  )
    throw new Error('Unknown dashboard route');
  const endpoint = new URL(serverUrl);
  if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password)
    throw new Error('Invalid dashboard URL');
  const base = endpoint.pathname;
  let end = base.length;
  while (end && base[end - 1] === '/') end--;
  endpoint.pathname = base.slice(0, end) + '/api/v1/' + path;
  endpoint.search = query?.toString() ?? '';
  endpoint.hash = '';
  return endpoint;
}

export async function dashboardGet(path: string, query?: URLSearchParams) {
  const { serverUrl, apiKey } = await getConfig();
  if (!serverUrl || !apiKey) throw new Error('Dashboard not connected');
  const endpoint = dashboardEndpoint(serverUrl, path, query);
  if (endpoint.origin !== new URL(serverUrl).origin) throw new Error('Dashboard origin changed');
  const response = await fetch(endpoint, {
    headers: { Authorization: 'Bearer ' + apiKey },
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Dashboard returned HTTP ' + response.status);
  return response;
}

async function activeBasics(): Promise<Basics | null> {
  const response = await dashboardGet('resumes/active');
  const data = await response.json();
  return data.resume?.resume?.basics ?? null;
}

async function getPdf(job: TrackedJob) {
  if (!/^[a-zA-Z0-9_-]+$/.test(job.id)) return;
  const response = await dashboardGet('jobs/' + job.id + '/artifacts/resume.pdf');
  if (Number(response.headers.get('content-length')) > maxPdfBytes) return;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!validPdf(bytes)) return;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const version = Array.from(digest.slice(0, 6), (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
  return { bytes, version };
}

function button(text: string) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'btn btn-secondary';
  el.textContent = text;
  return el;
}

export function offerFill(container: HTMLElement, job: TrackedJob, form: ApplicationForm) {
  const root = document.createElement('div');
  root.className = 'fill-plan';
  const prepare = button('Preview autofill');
  root.append(prepare);
  container.append(root);
  const file = eligibleFields(form.fields).find((field) => field.type === 'file');
  const selected = new Set<ApprovedField>();
  const apply = button('Fill selected fields');
  apply.disabled = true;
  function choice(item: ApprovedField, display: string) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => {
      if (input.checked) selected.add(item);
      else selected.delete(item);
      apply.disabled = selected.size === 0;
    });
    label.append(input, display);
    root.append(label);
  }
  async function preview() {
    prepare.disabled = true;
    prepare.textContent = 'Preparing preview…';
    const [basics, pdf] = await Promise.all([
      activeBasics().catch(() => null),
      file ? getPdf(job).catch(() => null) : null,
    ]);
    if (!root.isConnected) return;
    const plan = suggestions(form.fields, basics ?? {});
    root.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = job.title + ' · ' + job.company + ' · ' + form.host;
    root.append(heading);
    for (const item of plan) choice(item, item.label + ' — ' + item.value);
    if (!basics) root.append('Active résumé unavailable. Enter contact details manually. ');
    if (file && pdf) {
      const { id, type, label } = file;
      choice(
        { id, type, label, value: pdf.bytes.toBase64() },
        'Attach resume.pdf · ' + Math.ceil(pdf.bytes.length / 1024) + ' KB · ' + pdf.version
      );
      const download = button('Download this PDF');
      download.addEventListener('click', () => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([pdf.bytes], { type: 'application/pdf' }));
        link.download = 'resume.pdf';
        link.click();
        setTimeout(() => {
          URL.revokeObjectURL(link.href);
        }, 30000);
      });
      root.append(download);
    } else if (file) root.append('No valid tailored PDF available. Attach it manually. ');
    if (!plan.length && !pdf) {
      root.append('No eligible empty fields. Complete the form manually.');
      return;
    }
    const note = document.createElement('p');
    note.textContent =
      'Check each value and the PDF before filling. The site may receive them immediately. You submit the application.';
    root.append(note, apply);
  }
  prepare.addEventListener('click', () => {
    void preview().catch(() => {
      root.textContent = 'Could not prepare autofill. Complete the form manually.';
    });
  });
  return {
    apply,
    takeSelection() {
      const fields = Array.from(selected);
      selected.clear();
      root.replaceChildren('Checking the application again…');
      return fields;
    },
  };
}
