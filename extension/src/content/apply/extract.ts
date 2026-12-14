import { extractForm } from '../../background/vendored/apply/web/src/lib/apply/extract.ts';

// Upstream expects a Playwright Page or Frame. Only its local, no-argument
// DOM callback and URL are needed. Never interpret strings or page messages.
export async function inspectApplicationForm() {
  const context = {
    evaluate: <T>(read: () => T) => Promise.resolve().then(read),
    url: () => location.href,
  };
  const { fields } = await extractForm(context as Parameters<typeof extractForm>[0]);
  // Keep values, URL parameters and page title inside the content script.
  return fields
    .filter((field) => field.type !== 'password')
    .map(({ id, type, label, required, options, maxLength, combobox }) => ({
      id,
      type,
      label,
      required,
      options,
      maxLength,
      combobox,
    }));
}
