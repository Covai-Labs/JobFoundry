import { inspectApplicationForm } from './extract.ts';
import {
  eligibleFields,
  exactOption,
  validPdf,
  type ApprovedField,
  type FillRequest,
} from '../../shared/apply-plan.ts';
import { isSubmitControl } from '../../background/vendored/apply/web/src/lib/apply/submit-guard.mjs';

type Target = HTMLInputElement | HTMLSelectElement;

async function findTarget(request: FillRequest, approved: ApprovedField) {
  const form = await inspectApplicationForm();
  if (!form || form.documentKey !== request.documentKey || form.key !== request.key) return;
  const field = eligibleFields(form.fields).find(
    (item) =>
      item.id === approved.id && item.type === approved.type && item.label === approved.label
  );
  if (!field) return;
  const matches = document.querySelectorAll(`[data-co-field="${CSS.escape(field.id)}"]`);
  const el = matches[0];
  if (matches.length !== 1 || !(el instanceof HTMLInputElement || el instanceof HTMLSelectElement))
    return;
  if (
    el.matches(':disabled,[readonly],[aria-disabled=true]') ||
    el.value ||
    !el.getClientRects().length
  )
    return;
  if (
    isSubmitControl({ tag: el.tagName, type: el.type, role: el.getAttribute('role') ?? undefined })
  )
    return;
  return el;
}

function attach(el: HTMLInputElement, value: string) {
  if (el.files?.length || el.multiple) return;
  const accepts = el.accept.split(',').map((t) => t.trim().toLowerCase());
  if (el.accept && !accepts.some((t) => ['.pdf', 'application/pdf', '*/*'].includes(t))) return;
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  if (!validPdf(bytes)) return;
  const transfer = new DataTransfer();
  const file = new File([bytes], 'resume.pdf', { type: 'application/pdf' });
  transfer.items.add(file);
  el.files = transfer.files;
  return () => el.files?.[0] === file;
}

function setValue(el: Target, approved: ApprovedField) {
  if (el instanceof HTMLInputElement && el.type === 'file') {
    if (approved.type === 'file') return attach(el, approved.value);
    return;
  }
  let value = approved.value;
  if (el instanceof HTMLSelectElement) {
    if (el.multiple || approved.type !== 'select') return;
    const options = Array.from(el.options);
    const option =
      options[
        exactOption(
          options.map((item) => item.text),
          value
        )
      ];
    if (
      !option ||
      !option.value ||
      option.matches(':disabled') ||
      options.filter((item) => item.value === option.value).length !== 1
    )
      return;
    value = option.value;
  } else if (
    !['text', 'email', 'url', 'tel'].includes(el.type) ||
    el.type !== approved.type ||
    (el.maxLength >= 0 && value.length > el.maxLength)
  )
    return;
  // Use the native setter so React's change tracker sees the input event.
  const prototype =
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (!setter) return;
  setter.call(el, value);
  return () => el.value === value && el.validity.valid;
}

export async function fillApproved(request: FillRequest) {
  const checks = new Map<string, () => boolean>();
  for (const field of request.fields) {
    const el = await findTarget(request, field);
    if (!el) continue;
    const verify = setValue(el, field);
    if (!verify) continue;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    checks.set(field.id, () => el.isConnected && verify());
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  return request.fields.filter((field) => checks.get(field.id)?.()).map((field) => field.id);
}
