import { chromium } from 'playwright-core';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const extension = resolve(import.meta.dirname, '../.output/chrome-mv3');
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  executablePath: process.env.CHROMIUM_PATH,
  headless: true,
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
});
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const serverUrl = 'http://localhost:9987';
  const confirmed = [];
  const clicks = [];
  await context.exposeFunction('recordClick', (id) => clicks.push(id));
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'chrome-extension:') return route.continue();
    const html = (body) => route.fulfill({ contentType: 'text/html', body });
    if (url.origin === serverUrl && url.pathname === '/api/v1/spray/tracker') {
      const body = route.request().postDataJSON();
      if (body.action === 'confirmed') confirmed.push(body.job.key);
      return route.fulfill({ json: { known: false } });
    }
    if (url.origin === serverUrl) return html('<h1>Dashboard</h1>');
    if (url.hostname === 'www.foundit.in') {
      if (url.pathname.startsWith('/search/'))
        return html(`<input type="checkbox" aria-label="Quick Apply filter">
 <div class="job-card__card"><a href="/job/test-123">Test Analyst</a><span class="jobCardCompany">First</span></div>
 <div class="job-card__card"><a href="/job/test-222">Test Analyst</a><span class="jobCardCompany">External</span><i class="link-external-icon"></i></div>`);
      return html(
        `<aside><button id="applyBtn" onclick="recordClick('wrong')">Quick Apply</button></aside><div id="applyJobJD"><button id="applyBtn" onclick="recordClick('foundit');this.textContent='Applied just now'">Quick Apply</button></div>`
      );
    }
    if (url.hostname === 'www.naukri.com') {
      if (!url.pathname.startsWith('/job-listings-'))
        return html(
          '<article class="jobTuple"><a href="/job-listings-test-456">Test Analyst</a><a class="comp-name">Second</a>Quick Apply</article>'
        );
      return html(
        `<div class="jd-header"><button id="apply-button" onclick="recordClick('naukri');this.textContent='Applied'">Quick Apply</button></div>`
      );
    }
    return route.abort();
  });
  await worker.evaluate(
    (serverUrl) =>
      globalThis.chrome.storage.sync.set({
        'jobfoundry-config': { serverUrl, apiKey: 'test', passiveMode: false },
      }),
    serverUrl
  );
  const dashboard = await context.newPage();
  await dashboard.goto(serverUrl);
  await dashboard.waitForFunction(() => sessionStorage.jf_extension_active === 'true');
  const opened = context.waitForEvent('page');
  await dashboard.evaluate(() => window.postMessage({ type: 'JF_OPEN_SPRAY' }, location.origin));
  const page = await opened;
  page.setDefaultTimeout(16000);
  page.on('pageerror', (err) => console.error(err));
  await page.locator('[name=role]').fill('Analyst');
  await page.getByLabel('Naukri').check();
  await page.getByText('Preview matches').click();
  await page.locator('#pause').click();
  await page.getByText('Resume').waitFor();
  await page.locator('#stop').click();
  await page.getByText('Stopped.', { exact: true }).waitFor();
  assert.deepEqual(clicks, []);
  await page.getByText('Preview matches').click();
  await page.locator('#review').click();
  assert.equal(await page.locator('li').count(), 2);
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    assert.ok(await page.locator('dialog').isVisible());
    assert.ok(
      await page
        .locator('dialog')
        .evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            getComputedStyle(el).color !== getComputedStyle(el).backgroundColor
        )
    );
  }
  await page.getByText('Let’s skip it').click();
  assert.deepEqual(clicks, []);
  await page.locator('#review').click();
  await page.getByText('I accept the risk. Start applying').click();
  await page.getByText(/Finished. 2 confirmed/).waitFor();
  assert.deepEqual(clicks, ['foundit', 'naukri']);
  assert.deepEqual(confirmed, ['www.foundit.in:123', 'www.naukri.com:456']);
  console.log(
    'Passed: dashboard launch, preview, cancellation, both portal submissions and confirmations.'
  );
} finally {
  await context.close();
}
