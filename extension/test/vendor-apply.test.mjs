import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncApply } from '../scripts/vendor-apply.mjs';

test('Apply sync is repeatable and drift checks never repair the mirror', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jf-apply-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const dest = join(root, 'mirror');
  cpSync(join(import.meta.dirname, '../src/background/vendored/apply'), source, {
    recursive: true,
  });
  const options = { revision: 'a'.repeat(40) };
  await syncApply(source, dest, options);
  const file = join(dest, 'web/src/lib/apply/extract.ts');
  assert.equal(await syncApply(source, dest, options), 0);
  const check = () => syncApply(source, dest, { check: true });
  await check();
  writeFileSync(file, 'modified');
  unlinkSync(join(dest, 'LICENSE'));
  await assert.rejects(check, /LICENSE.*extract\.ts/);
  assert.equal(readFileSync(file, 'utf8'), 'modified');
  assert.equal(existsSync(join(dest, 'LICENSE')), false);
  await syncApply(source, dest, options);
  await check();
  const added = 'web/src/lib/apply/new-portal.mjs';
  writeFileSync(join(source, added), '');
  await assert.rejects(check, /upstream.json/);
  await syncApply(source, dest, options);
  assert.equal(existsSync(join(dest, added)), false);
  await check();
});
