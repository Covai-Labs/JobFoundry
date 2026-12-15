import { getConfig } from '../../shared/config.ts';
import { requestDraft } from '../../shared/apply-client.ts';
import type { ApplicationForm, ApprovedField, Field } from '../../shared/apply-plan.ts';
import type { TrackedJob } from '../../shared/apply-review.ts';
import {
  answerNamespace,
  personalQuestion,
  questionKey,
  screeningFields,
} from '../../shared/screening.ts';

function button(text: string) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'btn btn-secondary';
  el.textContent = text;
  return el;
}

async function namespace() {
  const { serverUrl, apiKey } = await getConfig();
  if (!serverUrl || !apiKey) throw new Error('No connection');
  return answerNamespace(serverUrl, apiKey);
}

// Extension-page local storage stays on this browser. Each question has its own
// key so editing one answer cannot clobber a different one in another window.
export function answerLibrary(panel: HTMLElement) {
  const library = document.createElement('details');
  library.className = 'screening';
  const title = document.createElement('summary');
  title.textContent = 'Saved screening answers';
  const content = document.createElement('div');
  library.append(title, content);
  panel.append(library);
  let version = 0;
  function clear() {
    version++;
    library.open = false;
    content.replaceChildren();
  }
  async function load() {
    const current = ++version;
    const prefix = await namespace();
    if (version !== current || !library.open) return;
    content.replaceChildren();
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const row = document.createElement('div');
      const label = document.createElement('label');
      const input = document.createElement('textarea');
      input.value = localStorage.getItem(key) ?? '';
      label.append(key.slice(prefix.length), input);
      const update = button('Update saved answer');
      const remove = button('Delete saved answer');
      update.addEventListener('click', () => {
        if (!input.value.trim()) return;
        try {
          localStorage.setItem(key, input.value.trim());
          update.textContent = 'Saved';
        } catch {
          update.textContent = 'Save failed. Retry';
        }
      });
      input.addEventListener('input', () => {
        update.textContent = 'Update saved answer';
      });
      remove.addEventListener('click', () => {
        try {
          localStorage.removeItem(key);
          row.remove();
        } catch {
          remove.textContent = 'Delete failed. Retry';
        }
      });
      row.append(label, update, remove);
      content.append(row);
    }
    if (!content.childElementCount) content.textContent = 'No answers saved for this connection.';
  }
  library.addEventListener('toggle', () => {
    if (!library.open) {
      clear();
      return;
    }
    void load().catch(() => {
      content.textContent = 'Saved answers unavailable.';
    });
  });
  return clear;
}

type Recheck = () => Promise<ApplicationForm | undefined>;

function editor(field: Field, job: TrackedJob & { namespace: string }, recheck: Recheck) {
  const box = document.createElement('div');
  const label = document.createElement('label');
  const input = document.createElement('textarea');
  input.rows = 4;
  input.placeholder = 'Write your answer or draft from résumé highlights';
  label.append(field.label, input);
  const draft = button('Draft with Copilot');
  const reuse = button('Load saved answer');
  const save = button('Save for reuse');
  const status = document.createElement('output');
  const approve = document.createElement('label');
  const checked = document.createElement('input');
  checked.type = 'checkbox';
  approve.append(checked, 'I verified this answer. Include it.');
  box.append(label, draft, reuse, save, status, approve);
  let waiting = false;
  let source: 'draft' | 'saved' | 'manual' = 'manual';
  function changed() {
    checked.checked = false;
    checked.disabled = !input.value.trim();
    save.disabled = checked.disabled;
    draft.disabled = waiting || Boolean(input.value);
    reuse.disabled = draft.disabled;
    status.textContent = '';
  }
  changed();
  input.addEventListener('input', () => {
    source = 'manual';
    changed();
  });
  async function compose() {
    waiting = true;
    changed();
    status.textContent = 'Finding relevant highlights…';
    try {
      const current = await recheck();
      if (!box.parentElement) return;
      if (
        !current ||
        !screeningFields(current.fields).some(
          (item) => item.id === field.id && item.label === field.label
        )
      ) {
        status.textContent = 'Question changed. Review this tab again.';
        return;
      }
      const value = await requestDraft(job, field.label);
      if (!box.isConnected || input.value) return;
      input.value = value;
      if (value) source = 'draft';
      status.textContent = value
        ? 'Check these résumé excerpts and edit for this job.'
        : 'No verified match. Write your own answer.';
    } catch {
      if (!input.value) status.textContent = 'Copilot unavailable. Write your own answer.';
    } finally {
      waiting = false;
      draft.disabled = Boolean(input.value);
      reuse.disabled = draft.disabled;
      checked.disabled = !input.value.trim();
      save.disabled = checked.disabled;
    }
  }
  draft.addEventListener('click', () => {
    void compose();
  });
  function saved(write: boolean) {
    try {
      const key = job.namespace + questionKey(field.label);
      if (!box.isConnected) return;
      if (write && input.value.trim()) {
        localStorage.setItem(key, input.value.trim());
        status.textContent = 'Saved in this browser for this connection.';
      } else if (!write && !input.value) {
        input.value = localStorage.getItem(key) ?? '';
        changed();
        if (input.value) source = 'saved';
        status.textContent = input.value
          ? 'Review this saved answer for the current role.'
          : 'No saved answer for this exact question.';
      }
    } catch {
      status.textContent = 'Saved answers unavailable.';
    }
  }
  save.addEventListener('click', () => {
    saved(true);
  });
  reuse.addEventListener('click', () => {
    saved(false);
  });
  return { box, checked, input, field, getSource: () => source };
}

export function offerScreening(
  container: HTMLElement,
  job: TrackedJob & { namespace: string },
  form: ApplicationForm,
  recheck: Recheck
) {
  const fields = screeningFields(form.fields);
  const personal = form.fields.filter(personalQuestion);
  if (personal.length) {
    const warning = document.createElement('p');
    warning.textContent =
      'Check eligibility and answer personally before drafting — ' +
      personal.map((field) => field.label).join(' · ');
    container.append(warning);
  }
  if (!fields.length) return;
  const section = document.createElement('details');
  section.className = 'screening';
  const summary = document.createElement('summary');
  summary.textContent = 'Screening answers · ' + job.title + ' · ' + job.company;
  const note = document.createElement('p');
  note.textContent =
    'Copilot sends one question, role, company and résumé highlights to your configured provider. Saving replaces the answer for this question in this browser. Inserting shares checked answers with the site and clears this review.';
  const editors = fields.map((field) => editor(field, job, recheck));
  const insert = button('Insert checked answers');
  insert.disabled = true;
  section.append(summary, note, ...editors.map((item) => item.box), insert);
  container.append(section);
  function refresh() {
    insert.disabled = !editors.some((item) => item.checked.checked);
  }
  section.addEventListener('change', refresh);
  section.addEventListener('input', refresh);
  function approved(): ApprovedField[] {
    return editors
      .filter((item) => item.checked.checked && item.input.value.trim())
      .map(({ input, field }) => ({
        id: field.id,
        type: field.type,
        label: field.label,
        value: input.value.trim(),
      }));
  }
  function snapshot() {
    const approvedItems = editors
      .filter((item) => item.checked.checked && item.input.value.trim())
      .map((item) => ({
        question: item.field.label,
        answer: item.input.value.trim(),
        source: item.getSource(),
      }));
    const draftItems = editors
      .filter((item) => !item.checked.checked && item.input.value.trim())
      .map((item) => ({
        question: item.field.label,
        answer: item.input.value.trim(),
        source: 'draft' as const,
      }));
    return { approved: approvedItems, drafts: draftItems };
  }
  return { insert, approved, snapshot };
}
