import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const modules = [
  'checkbox-options.mjs',
  'extract.ts',
  'option-match.mjs',
  'resume-label.mjs',
  'sensitive-questions.mjs',
  'submit-guard.mjs',
];
const tests = [
  'apply-checkbox-options',
  'apply-option-match',
  'apply-own-label',
  'apply-star-required',
  'apply-resume-label',
  'sensitive-questions',
  'submit-guard',
  'submit-guard-locales',
];

// Preserve the upstream layout so the original tests resolve their own imports.
const dir = 'web/src/lib/apply';
const applyFiles = [
  'LICENSE',
  'tests/required-tools.mjs',
  'web/tests/helpers/web-ts-alias-loader.mjs',
  'web/tests/fixtures/apply-own-label.html',
  'web/tests/fixtures/apply-star-required.html',
  ...modules.map((name) => dir + '/' + name),
  ...tests.map((name) => 'web/tests/lib/' + name + '.test.mjs'),
];

export function syncApply(src, dest, { check = false, revision } = {}) {
  const inventory = readdirSync(join(src, dir)).sort();
  const metadata = join(dest, 'upstream.json');
  const previous = existsSync(metadata) ? JSON.parse(readFileSync(metadata, 'utf8')) : {};
  const added = inventory.filter(
    (name) => !modules.includes(name) && !previous.inventory?.includes(name)
  );
  if (previous.inventory && added.length)
    console.warn('Review new career-ops Apply files (excluded):', added.join(', '));

  const changes = [];
  for (const file of applyFiles) {
    const bytes = readFileSync(join(src, file));
    const target = join(dest, file);
    if (!existsSync(target) || !readFileSync(target).equals(bytes))
      changes.push({ file, target, bytes });
  }
  const inventoryChanged = JSON.stringify(previous.inventory) !== JSON.stringify(inventory);
  if (check) {
    const drift = changes.map((change) => change.file);
    if (inventoryChanged || !/^[a-f0-9]{40}$/.test(previous.revision)) drift.push('upstream.json');
    if (drift.length) throw new Error('Apply vendor drift: ' + drift.join(', '));
    return;
  }

  revision ??= execFileSync('git', ['-C', src, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
  for (const { target, bytes } of changes) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  if (changes.length || inventoryChanged || previous.revision !== revision) {
    writeFileSync(metadata, JSON.stringify({ revision, inventory }, null, 2) + '\n');
  }
  console.log('Apply files updated:', changes.length);
}
