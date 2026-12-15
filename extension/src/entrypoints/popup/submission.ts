import { browser } from 'wxt/browser';
import {
  confirmApplication,
  getApplication,
  updateApplication,
} from '../../shared/apply-client.ts';
import type { TrackedJob } from '../../shared/apply-review.ts';
import {
  buildSubmissionSnapshot,
  type AnswerSnapshotEntry,
  type SubmissionDetectionResult,
  type SubmissionSessionState,
} from '../../shared/apply-submission.ts';

function toDateInputValue(ms: number): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function fromDateInputValue(value: string): number {
  if (!value) return Date.now();
  const parsed = Date.parse(`${value}T12:00:00`);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : Date.now();
}

export function renderSubmissionPanel(
  container: HTMLElement,
  {
    job,
    session,
    detection,
    onApplied,
  }: {
    job: TrackedJob;
    session: SubmissionSessionState;
    detection?: SubmissionDetectionResult | null;
    onApplied?: () => void;
  }
) {
  const box = document.createElement('details');
  box.className = 'screening';
  box.open = detection?.state === 'confirmed' || job.status === 'applied';

  const summary = document.createElement('summary');
  summary.textContent =
    detection?.state === 'confirmed'
      ? `Submission detected · Mark ${job.title} Applied`
      : job.status === 'applied'
        ? `Application record · ${job.title}`
        : `Confirm submission · ${job.title}`;

  const statusText = document.createElement('p');
  if (detection?.state === 'validation_error') {
    statusText.textContent = detection.reason;
  } else if (detection?.state === 'confirmed') {
    statusText.textContent =
      'Confirmation detected locally. Review the date, CV version, and approved answers before updating your tracker.';
  } else if (detection?.state === 'ambiguous') {
    statusText.textContent = detection.reason;
  } else {
    statusText.textContent =
      'Submitted outside the extension or on another page? Record your confirmed date, CV version, and answers here.';
  }

  const form = document.createElement('div');
  form.className = 'fill-plan';

  const dateLabel = document.createElement('label');
  const dateInput = document.createElement('input');
  dateInput.type = 'date';
  dateInput.value = toDateInputValue(Date.now());
  dateLabel.append('Confirmed date', dateInput);

  const cvLabelWrap = document.createElement('label');
  const cvInput = document.createElement('input');
  cvInput.type = 'text';
  const initialCv = session.currentCv();
  cvInput.placeholder = 'e.g. resume.pdf · abc123 or Master Resume';
  cvInput.value = initialCv.cvLabel || initialCv.cvVersion || '';
  let restoredCvVersion: string | null = null;
  let userEditedCv = false;
  cvInput.addEventListener('input', () => {
    userEditedCv = true;
  });
  cvLabelWrap.append('Selected CV version', cvInput);

  const followUpLabel = document.createElement('label');
  const followUpSelect = document.createElement('select');
  for (const [label, days] of [
    ['No follow-up reminder', '0'],
    ['Follow up in 3 days', '3'],
    ['Follow up in 7 days', '7'],
    ['Follow up in 14 days', '14'],
  ]) {
    followUpSelect.add(new Option(label, days));
  }
  followUpSelect.value = '7';
  followUpLabel.append('Follow-up reminder', followUpSelect);

  const noteLabel = document.createElement('label');
  const noteInput = document.createElement('input');
  noteInput.type = 'text';
  noteInput.placeholder = 'Optional follow-up note';
  noteLabel.append('Reminder note', noteInput);

  const answersWrap = document.createElement('div');
  const answersHeading = document.createElement('p');
  const addAnswerBtn = document.createElement('button');
  addAnswerBtn.type = 'button';
  addAnswerBtn.className = 'btn btn-secondary';
  addAnswerBtn.textContent = '+ Add manual answer';

  const current = session.currentAnswers();
  let workingAnswers: AnswerSnapshotEntry[] = [
    ...current.approved.map((a) => ({
      question: a.question,
      answer: a.answer,
      status: 'submitted' as const,
      source: a.source,
    })),
    ...current.drafts.map((a) => ({
      question: a.question,
      answer: a.answer,
      status: 'draft' as const,
      source: a.source,
    })),
  ];

  function renderAnswers() {
    answersWrap.replaceChildren();
    const submittedCount = workingAnswers.filter((a) => a.status === 'submitted').length;
    const draftCount = workingAnswers.filter((a) => a.status === 'draft').length;
    answersHeading.textContent = `Answer snapshot: ${submittedCount} submitted, ${draftCount} draft(s).`;
    answersWrap.append(answersHeading);
    for (const item of workingAnswers) {
      const row = document.createElement('label');
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = item.status === 'submitted';
      toggle.addEventListener('change', () => {
        item.status = toggle.checked ? 'submitted' : 'draft';
        renderAnswers();
      });
      const qInput = document.createElement('input');
      qInput.type = 'text';
      qInput.placeholder = 'Question prompt';
      qInput.value = item.question;
      qInput.addEventListener('input', () => {
        item.question = qInput.value;
      });
      const text = document.createElement('textarea');
      text.rows = 2;
      text.placeholder = 'Approved answer';
      text.value = item.answer;
      text.addEventListener('input', () => {
        item.answer = text.value;
      });
      row.append(toggle, item.status === 'submitted' ? 'Submitted' : 'Draft', qInput, text);
      answersWrap.append(row);
    }
    answersWrap.append(addAnswerBtn);
  }
  addAnswerBtn.addEventListener('click', () => {
    workingAnswers.push({ question: '', answer: '', status: 'submitted', source: 'manual' });
    renderAnswers();
  });
  renderAnswers();

  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'btn btn-secondary';
  submitBtn.textContent = 'Confirm & mark Applied';
  submitBtn.disabled = detection?.state === 'validation_error';

  const feedback = document.createElement('output');

  let hasExistingRecord = false;
  let existingFollowUpAt: number | null = null;
  let loadFailed = false;
  let loadingRecord = false;

  if (job.status === 'applied') {
    loadingRecord = true;
    submitBtn.disabled = true;
    feedback.textContent = 'Loading existing application record…';
    void getApplication(job.id)
      .then((existing) => {
        loadingRecord = false;
        if (!box.isConnected) return;
        if (!existing) {
          hasExistingRecord = false;
          submitBtn.textContent = 'Confirm & mark Applied';
          submitBtn.disabled = detection?.state === 'validation_error';
          feedback.textContent = '';
          return;
        }
        hasExistingRecord = true;
        submitBtn.textContent = 'Save tracker corrections';
        submitBtn.disabled = detection?.state === 'validation_error';
        feedback.textContent = '';
        dateInput.value = toDateInputValue(existing.confirmed_at);
        restoredCvVersion = existing.cv_version ?? null;
        if (!userEditedCv) {
          cvInput.value = existing.cv_label || existing.cv_version || '';
        }
        existingFollowUpAt = existing.follow_up_at ?? null;
        const keepLabel = existingFollowUpAt
          ? `Keep current (${toDateInputValue(existingFollowUpAt)})`
          : 'Keep current (none)';
        followUpSelect.add(new Option(keepLabel, 'keep'), 0);
        followUpSelect.value = 'keep';
        if (existing.follow_up_note) noteInput.value = existing.follow_up_note;
        if (Array.isArray(existing.answers) && existing.answers.length) {
          workingAnswers = existing.answers;
          renderAnswers();
        }
      })
      .catch(() => {
        loadingRecord = false;
        loadFailed = true;
        if (!box.isConnected) return;
        submitBtn.disabled = true;
        feedback.textContent = 'Could not load existing application record. Retry.';
      });
  }

  let saving = false;
  submitBtn.addEventListener('click', async () => {
    if (saving || loadingRecord || loadFailed || detection?.state === 'validation_error') return;
    const confirmedAt = fromDateInputValue(dateInput.value);
    const liveCv = session.currentCv();
    const cvText = cvInput.value.trim();
    const cvVersion = userEditedCv
      ? cvText || null
      : liveCv.cvVersion || restoredCvVersion || cvText || null;
    const cvLabel = userEditedCv ? cvText || null : cvText || liveCv.cvLabel || null;

    const followUpChoice = followUpSelect.value;
    const followUpAt = followUpChoice === 'keep' ? existingFollowUpAt : null;
    const followUpDays =
      followUpChoice === 'keep' ? null : Number(followUpChoice) > 0 ? Number(followUpChoice) : null;

    const payload = buildSubmissionSnapshot({
      approvedAnswers: workingAnswers.filter((a) => a.status === 'submitted'),
      draftAnswers: workingAnswers.filter((a) => a.status === 'draft'),
      cvVersion,
      cvLabel,
      confirmedAt,
      source: detection?.state === 'confirmed' ? 'extension' : 'manual',
      followUpDays,
      followUpAt,
      followUpNote: noteInput.value.trim() || null,
    });

    const dedupeKey = session.dedupeKey(job.id, payload);
    if (!hasExistingRecord && session.hasSubmitted(dedupeKey)) {
      feedback.textContent = 'Already recorded in your tracker.';
      return;
    }

    saving = true;
    submitBtn.disabled = true;
    feedback.textContent = 'Updating tracker…';
    try {
      if (hasExistingRecord) {
        await updateApplication(job.id, payload);
        existingFollowUpAt = payload.followUpAt;
        feedback.textContent = 'Application record updated.';
      } else {
        await confirmApplication(job.id, payload);
        session.markSubmitted(dedupeKey);
        hasExistingRecord = true;
        existingFollowUpAt = payload.followUpAt;
        job.status = 'applied';
        submitBtn.textContent = 'Save tracker corrections';
        feedback.textContent = payload.followUpAt
          ? `Marked Applied with follow-up reminder on ${toDateInputValue(payload.followUpAt)}.`
          : 'Marked Applied in your tracker.';
        onApplied?.();
      }
      if (payload.followUpAt) {
        try {
          await browser.alarms?.create(`follow-up:${job.id}`, { when: payload.followUpAt });
        } catch {
          // Ignore in environments without alarms permission/API
        }
      }
    } catch {
      feedback.textContent = 'Could not update tracker. Check your dashboard connection and retry.';
    } finally {
      saving = false;
      submitBtn.disabled = detection?.state === 'validation_error';
    }
  });

  form.append(dateLabel, cvLabelWrap, followUpLabel, noteLabel, answersWrap, submitBtn, feedback);
  box.append(summary, statusText, form);
  container.append(box);
  return box;
}
