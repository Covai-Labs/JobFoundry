import { pickComboboxOption } from '../background/vendored/apply/web/src/lib/apply/option-match.mjs';
import { isResumeLabel } from '../background/vendored/apply/web/src/lib/apply/resume-label.mjs';
import type { inspectApplicationForm } from '../content/apply/extract.ts';

export type ApplicationForm = NonNullable<Awaited<ReturnType<typeof inspectApplicationForm>>>;
export type Field = ApplicationForm['fields'][number];
export type ApprovedField = Pick<Field, 'id' | 'type' | 'label'> & { value: string };
export type FillRequest = Pick<ApplicationForm, 'key' | 'documentKey'> & {
  fields: ApprovedField[];
};

export interface Basics {
  name?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  url?: string;
  location?: { city?: string; region?: string; postalCode?: string; countryCode?: string };
  profiles?: { network?: string; url?: string }[];
}

const labels = new Map([
  ['full name', 'name'],
  ['first name', 'firstName'],
  ['given name', 'firstName'],
  ['last name', 'lastName'],
  ['family name', 'lastName'],
  ['your full name', 'name'],
  ['email', 'email'],
  ['email address', 'email'],
  ['phone', 'phone'],
  ['phone number', 'phone'],
  ['mobile number', 'phone'],
  ['city', 'city'],
  ['current city', 'city'],
  ['state', 'region'],
  ['postal code', 'postalCode'],
  ['zip code', 'postalCode'],
  ['country', 'countryCode'],
  ['website', 'url'],
  ['personal website', 'url'],
  ['linkedin', 'linkedin'],
  ['linkedin profile', 'linkedin'],
  ['linkedin url', 'linkedin'],
  ['linkedin profile url', 'linkedin'],
  ['github', 'github'],
  ['github url', 'github'],
]);

function fieldKey(field: Field) {
  const label = field.label.toLowerCase().replaceAll('*', '').trim().replace(/:$/, '').trim();
  if (field.type === 'file') {
    const name = label.replace(/^upload (?:your )?/, '').replace(/ \(pdf\)$/, '');
    if (
      isResumeLabel(label) &&
      ['resume', 'résumé', 'cv', 'curriculum vitae', 'resume/cv', 'cv/resume'].includes(name)
    )
      return 'pdf';
    return;
  }
  if (['text', 'email', 'url', 'tel', 'select'].includes(field.type)) return labels.get(label);
}

export function eligibleFields(fields: Field[]) {
  const counts = new Map<string, number>();
  for (const field of fields) {
    const key = fieldKey(field);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return fields.filter((field) => {
    const key = fieldKey(field);
    if (!key || field.sensitive || !['Optional', 'Missing'].includes(field.state)) return false;
    return counts.get(key) === 1;
  });
}

export function exactOption(options: string[], input: string) {
  const index = pickComboboxOption(options, input);
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const wanted = normalize(input);
  const matches = options.filter((opt) => normalize(opt) === wanted);
  return index >= 0 && matches.length === 1 && options.at(index) === matches[0] ? index : -1;
}

export function suggestions(fields: Field[], basics: Basics) {
  const values = new Map<string, unknown>(
    Object.entries({
      ...basics.location,
      name: basics.name,
      firstName: basics.firstName,
      lastName: basics.lastName,
      email: basics.email,
      phone: basics.phone,
      url: basics.url,
    })
  );
  for (const profile of basics.profiles ?? []) {
    const network = profile.network?.toLowerCase();
    if (network === 'linkedin' || network === 'github') values.set(network, profile.url);
  }
  const plan: ApprovedField[] = [];
  for (const field of eligibleFields(fields)) {
    const key = fieldKey(field);
    const raw = key && values.get(key);
    if (typeof raw !== 'string' || !raw.trim() || field.type === 'file') continue;
    const options = field.options ?? [];
    const value = field.type === 'select' ? options[exactOption(options, raw)] : raw.trim();
    if (value) plan.push({ id: field.id, type: field.type, label: field.label, value });
  }
  return plan;
}

export const maxPdfBytes = 10 * 1024 * 1024;
export function validPdf(bytes: Uint8Array) {
  return bytes.length <= maxPdfBytes && new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-';
}
