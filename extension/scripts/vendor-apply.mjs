import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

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

async function readOptional(file) {
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

// Replace the directory entry atomically, even if the previous file is a link.
async function replaceFile(file, bytes) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = file + '.' + randomUUID();
  await writeFile(temporary, bytes, { flag: 'wx' });
  try {
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

function upstreamRevision(src) {
  const git =
    process.env.CAREER_OPS_GIT ??
    (process.platform === 'win32' ? String.raw`C:\Program Files\Git\cmd\git.exe` : '/usr/bin/git');
  if (!isAbsolute(git)) throw new Error('CAREER_OPS_GIT must be an absolute path');
  return execFileSync(git, ['-C', src, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

export async function syncApply(src, dest, { check = false, revision } = {}) {
  const inventory = (await readdir(join(src, dir))).sort();
  const metadata = join(dest, 'upstream.json');
  const previous = JSON.parse((await readOptional(metadata))?.toString() ?? '{}');
  const added = inventory.filter(
    (name) => !modules.includes(name) && !previous.inventory?.includes(name)
  );
  if (previous.inventory && added.length)
    console.warn('Review new career-ops Apply files (excluded):', added.join(', '));

  const changes = [];
  for (const file of applyFiles) {
    const bytes = await readFile(join(src, file));
    const target = join(dest, file);
    if (!(await readOptional(target))?.equals(bytes)) changes.push({ file, target, bytes });
  }
  const inventoryChanged = JSON.stringify(previous.inventory) !== JSON.stringify(inventory);
  if (check) {
    const drift = changes.map((change) => change.file);
    if (inventoryChanged || !/^[a-f0-9]{40}$/.test(previous.revision)) drift.push('upstream.json');
    if (drift.length) throw new Error('Apply vendor drift: ' + drift.join(', '));
    return;
  }

  revision ??= upstreamRevision(src);
  for (const { target, bytes } of changes) await replaceFile(target, bytes);
  if (changes.length || inventoryChanged || previous.revision !== revision) {
    await replaceFile(metadata, JSON.stringify({ revision, inventory }, null, 2) + '\n');
  }
  console.log('Apply files updated:', changes.length);
  return changes.length;
}
