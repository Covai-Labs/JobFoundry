import type { Field } from './apply-plan.ts';
import { isSensitiveQuestion } from '../background/vendored/apply/web/src/lib/apply/sensitive-questions.mjs';

export function personalQuestion(field: Field) {
  return (
    field.sensitive ||
    isSensitiveQuestion(field.label) ||
    /\b(clearance|eligible|eligibility|relocate|relocation|commute|travel|availability|notice period|start date|pay|ctc|remuneration|authori[sz]ation|sponsored|certify|attest|declare|agree|consent|captcha|accommodation|disclose|conflict of interest)\b/i.test(
      field.label
    )
  );
}

export function questionKey(text: string) {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function screeningFields(fields: Field[]) {
  const unique = new Set<string>();
  const repeated = new Set<string>();
  for (const field of fields) {
    const key = questionKey(field.label);
    if (unique.has(key)) repeated.add(key);
    unique.add(key);
  }
  return fields.filter((field) => {
    const label = field.label;
    // Upstream truncates labels at 160 characters. Never approve a partial question.
    return (
      field.type === 'textarea' &&
      ['Optional', 'Missing'].includes(field.state) &&
      label.length < 160 &&
      !repeated.has(questionKey(label)) &&
      !personalQuestion(field) &&
      /\b(experience|skills?|projects?|achievements?|accomplishments?|challenges?|background|qualifications?|proudest|problem you solved)\b/i.test(
        label
      )
    );
  });
}

export async function answerNamespace(serverUrl: string, apiKey: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([serverUrl, apiKey]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return (
    'apply-answers-' + Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') + ':'
  );
}
