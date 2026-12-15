import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screeningFields, answerNamespace } from '../src/shared/screening.ts';

test('screening limits drafts to complete, unambiguous experience questions', () => {
  const question = (label, state = 'Missing') => ({ label, state, type: 'textarea' });
  const work = question('Describe a project');
  assert.deepEqual(
    screeningFields([
      work,
      question('Describe your salary expectations based on experience'),
      question('Does your experience require visa sponsorship?'),
      question('Are you authorized to work with this background?'),
      question('Skills and clearance'),
      question('Project ' + 'x'.repeat(152)),
      question('Experience', 'Filled'),
      question('Personal note'),
    ]),
    [work]
  );
  assert.deepEqual(screeningFields([work, question('DESCRIBE   A PROJECT', 'Filled')]), []);
});

test('answers stay separate across dashboard credentials and installations', async () => {
  const first = await answerNamespace('https://a.example', 'fixture-key');
  assert.equal(first.includes('fixture-key'), false);
  assert.notEqual(first, await answerNamespace('https://a.example', 'other-key'));
  assert.notEqual(first, await answerNamespace('https://b.example', 'fixture-key'));
});
