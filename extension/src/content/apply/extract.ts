import { checkApplicationFrame } from '../../shared/apply-frame.ts';
import { postingKey } from '../../shared/apply-review.ts';
import { extractForm } from '../../background/vendored/apply/web/src/lib/apply/extract.ts';
import { isSensitiveQuestion } from '../../background/vendored/apply/web/src/lib/apply/sensitive-questions.mjs';

const documentKey = crypto.randomUUID();

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export function populated(el: Control) {
  if (el instanceof HTMLSelectElement) {
    return Array.from(el.selectedOptions).some(
      (option) => Boolean(option.value.trim()) && !option.disabled
    );
  }
  if (el instanceof HTMLInputElement) {
    if (el.type === 'radio' || el.type === 'checkbox') return el.checked;
    if (el.type === 'file') return Boolean(el.files?.length);
  }
  return Boolean(el.value.trim());
}

// The callback comes only from the packaged extractor. Return metadata, never answers.
export async function inspectApplicationForm() {
  const host = location.hostname;
  const key = postingKey(location.href);
  if (!key || checkApplicationFrame() !== 'application') return null;
  const context = {
    evaluate: <T>(read: () => T) => Promise.resolve().then(read),
    url: () => location.href,
  };
  const { fields } = await extractForm(context as Parameters<typeof extractForm>[0]);
  const controls = new Map<string, Control[]>();
  for (const el of document.querySelectorAll<Control>(
    'input[data-co-field],select[data-co-field],textarea[data-co-field]'
  )) {
    const handle = el.dataset.coField;
    if (handle) {
      const group = controls.get(handle) ?? [];
      group.push(el);
      controls.set(handle, group);
    }
  }
  return {
    host,
    documentKey,
    key,
    fields: fields
      .filter((field) => field.type !== 'password')
      .map(({ id, type, label, required, options, combobox }) => {
        const elements = controls.get(id) ?? [];
        const state = fieldState(elements, required, combobox);
        return {
          id,
          type,
          label,
          required,
          options,
          sensitive: isSensitiveQuestion(label),
          state,
        };
      }),
  };
}

function fieldState(elements: Control[], required: boolean, combobox?: boolean) {
  if (!elements.length || combobox === true || elements.every((el) => el.disabled))
    return 'Check manually';
  if (elements.some(populated)) return 'Filled';
  return required ? 'Missing' : 'Optional';
}
