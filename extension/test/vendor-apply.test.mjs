import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncApply } from '../scripts/vendor-apply.mjs';

test('Apply sync is repeatable and drift checks never repair the mirror', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jf-apply-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const dest = join(root, 'mirror');
  cpSync(join(import.meta.dirname, '../src/background/vendored/apply'), source, {
    recursive: true,
  });
  const options = { revision: 'a'.repeat(40) };
  syncApply(source, dest, options);
  const file = join(dest, 'web/src/lib/apply/extract.ts');
  const original = statSync(file, { bigint: true }).mtimeNs;
  syncApply(source, dest, options);
  assert.equal(statSync(file, { bigint: true }).mtimeNs, original);
  const check = () => syncApply(source, dest, { check: true });
  check();
  writeFileSync(file, 'modified');
  unlinkSync(join(dest, 'LICENSE'));
  assert.throws(check, /LICENSE.*extract\.ts/);
  assert.equal(readFileSync(file, 'utf8'), 'modified');
  assert.equal(existsSync(join(dest, 'LICENSE')), false);
  syncApply(source, dest, options);
  check();
  const added = 'web/src/lib/apply/new-portal.mjs';
  writeFileSync(join(source, added), '');
  assert.throws(check, /upstream.json/);
  syncApply(source, dest, options);
  assert.equal(existsSync(join(dest, added)), false);
  check();
});
