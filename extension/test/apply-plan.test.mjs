import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eligibleFields, suggestions, validPdf, exactOption } from '../src/shared/apply-plan.ts';

function field(label, type = 'text', extra = {}) {
  return { label, type, state: 'Missing', id: label, ...extra };
}
const basics = {
  name: 'Test Candidate',
  phone: '1234',
  email: 'candidate@example.org',
  location: { city: 'Chennai' },
  profiles: [{ network: 'LinkedIn', url: 'https://example.org/profile' }],
};

test('suggest only known, empty profile fields and unambiguous native options', () => {
  const inputs = [
    field('Full name *'),
    field('City', 'select', { options: ['Mumbai', 'Chennai'] }),
    field('LinkedIn profile', 'url'),
    field('First name'),
    field('Country'),
    field('Email', 'email', { state: 'Filled' }),
    field('Phone', 'tel', { sensitive: true }),
  ];
  assert.deepEqual(
    suggestions(inputs, basics).map((f) => f.value),
    [basics.name, basics.location.city, basics.profiles[0].url]
  );
  assert.equal(exactOption(['Choose', 'New\u00a0York'], 'New York'), 1);
  assert.equal(exactOption(['New\u00a0York', 'New York'], 'New York'), -1);
  assert.equal(exactOption(['New York', 'New\u00a0York'], 'New York'), -1);
  assert.equal(exactOption(['New York City'], 'York'), -1);
  assert.equal(exactOption(['York', 'YORK'], 'York'), -1);
});
test('leave repeated or unknown questions and declarations to the applicant', () => {
  const inputs = [
    field('Phone'),
    field('Phone number'),
    field('Email', 'checkbox'),
    field('I agree', 'radio'),
    field('Work authorization'),
    field('Name of reference'),
    field('City', 'select', { state: 'Check manually' }),
    field('Expected salary'),
  ];
  assert.deepEqual(suggestions(inputs, basics), []);
});
test('require one clear résumé target and a PDF signature', () => {
  const cv = field('Resume/CV *', 'file');
  assert.deepEqual(
    eligibleFields([cv, field('Cover letter', 'file'), field('Other resume attachments', 'file')]),
    [cv]
  );
  assert.deepEqual(eligibleFields([cv, field('CV', 'file')]), []);
  assert.equal(validPdf(Buffer.from('%PDF-1.7')), true);
  assert.equal(validPdf(Buffer.from('<html>error')), false);
});
