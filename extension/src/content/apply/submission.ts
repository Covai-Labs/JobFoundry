import { isSubmitControl } from '../../background/vendored/apply/web/src/lib/apply/submit-guard.mjs';
import { postingKey } from '../../shared/apply-review.ts';
import {
  detectSubmissionState,
  type SubmissionDetectionResult,
} from '../../shared/apply-submission.ts';

function isVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

export function inspectSubmissionStatus(): SubmissionDetectionResult & {
  url: string;
  key: string | null;
} {
  const url = location.href;
  const key = postingKey(url);

  const visibleForms = Array.from(document.querySelectorAll('form')).filter(isVisible);
  const hasApplicationForm = visibleForms.some((form) =>
    Boolean(form.querySelector('input:not([type="hidden"]), select, textarea'))
  );

  const submitControls = Array.from(
    document.querySelectorAll<HTMLElement>(
      'button, input[type="submit"], input[type="button"], [role="button"]'
    )
  ).filter((el) => {
    if (!isVisible(el)) return false;
    return isSubmitControl({
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type')?.toLowerCase() ?? '',
      role: el.getAttribute('role')?.toLowerCase() ?? el.tagName.toLowerCase(),
      inForm: Boolean(el.closest('form')),
      aria: el.getAttribute('aria-label') ?? '',
      text: el.textContent ?? '',
      value: (el as HTMLInputElement).value ?? '',
      title: el.getAttribute('title') ?? '',
    });
  });

  const validationErrors: string[] = [];
  for (const el of document.querySelectorAll(
    '[aria-invalid="true"], .field-error, .error-message, .form-error, [role="alert"]'
  )) {
    if (!isVisible(el)) continue;
    const msg = (el.textContent ?? '').trim();
    if (el.getAttribute('aria-invalid') === 'true') {
      validationErrors.push(msg || 'Invalid field');
    } else if (msg && /error|required|invalid|blank|must|fix|problem/i.test(msg)) {
      validationErrors.push(msg.slice(0, 200));
    }
  }

  const confirmationSelectorsMatched = Array.from(
    document.querySelectorAll(
      '#application_confirmation, .application-confirmation, .confirmation, [data-qa="confirmation"]'
    )
  ).some(isVisible);

  const text = (document.body?.innerText ?? '').slice(0, 8000);
  const result = detectSubmissionState({
    url,
    title: document.title,
    text,
    hasApplicationForm,
    hasSubmitControl: submitControls.length > 0,
    validationErrors,
    confirmationSelectorsMatched,
  });

  return {
    ...result,
    url,
    key,
  };
}
