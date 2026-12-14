import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const extension = resolve(import.meta.dirname, '../.output/chrome-mv3');
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  executablePath: process.env.CHROMIUM_PATH,
  headless: true,
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
});
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const page = await context.newPage();
  // Match the packaged content script without making a live job-board request.
  const url = 'https://job-boards.greenhouse.io/fixture/jobs/123';
  await page.route('**/*', (route) =>
    route.request().url() === url
      ? route.fulfill({
          contentType: 'text/html',
          body: `<form>
      <label>Email<input type="email" required value="private@example.org"></label>
      <label>Password<input type="password" value="secret"></label>
      <label>City<select><option>Choose</option><option>Chennai</option><option>Mumbai</option></select></label>
      <label>Resume<input type="file"></label>
      <button type="submit">Submit</button>
    </form>`,
        })
      : route.abort()
  );
  await page.goto(url);
  assert.equal(await page.locator('[data-co-field]').count(), 0);
  const fields = await worker.evaluate(async (url) => {
    const [tab] = await globalThis.chrome.tabs.query({ url });
    const response = await globalThis.chrome.tabs.sendMessage(tab.id, {
      id: 1,
      type: 'content:inspectApplicationForm',
      timestamp: Date.now(),
    });
    return response.res;
  }, url);
  assert.deepEqual(
    fields.map((f) => [f.label, f.type]),
    [
      ['Email', 'email'],
      ['City', 'select'],
      ['Resume', 'file'],
    ]
  );
  assert.equal(fields[0].required, true);
  assert.deepEqual(fields[1].options, ['Chennai', 'Mumbai']);
  assert.ok(fields.every((field) => !('value' in field)));
  assert.equal(await page.locator('input[type=email]').inputValue(), 'private@example.org');
  assert.equal(await page.locator('input[type=file]').getAttribute('data-co-field'), fields[2].id);
  console.log('Bundled Apply extraction passed in Chromium.');
} finally {
  await context.close();
}
