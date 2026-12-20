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
  let failSync = true;
  let switched = false;
  const dashboardUrl = 'http://localhost:5173';
  const confirmed = [];
  const clicks = [];
  await context.exposeFunction('recordClick', (id) => clicks.push(id));
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (route.request().isNavigationRequest()) console.log(url.href);
    if (url.protocol === 'chrome-extension:') return route.continue();
    const fixture = (body) => route.fulfill({ contentType: 'text/html', body });
    if (url.origin === serverUrl && url.pathname === '/api/v1/spray/tracker') {
      const body = route.request().postDataJSON();
      if (body.action === 'confirmed') {
        if (failSync && body.job.key.endsWith(':123')) return route.fulfill({ status: 503 });
        confirmed.push(body.job.key);
      }
      return route.fulfill({ json: { known: false, recorded: true } });
    }
    if (url.origin === dashboardUrl) return fixture(`<h1>Dashboard</h1>`);
    if (url.hostname === 'www.foundit.in') {
      if (url.pathname.startsWith('/search/'))
        return fixture(`<header><span data-user-id="alice"></span></header><input type="checkbox" aria-label="Quick Apply filter">
 <div class="job-card__card"><a href="/job/test-123">Test Analyst</a><span class="jobCardCompany">First</span></div>
 <div class="job-card__card"><a href="/job/test-222">Test Analyst</a><span class="jobCardCompany">External</span><i class="link-external-icon"></i></div>`);
      return fixture(
        `<header><span data-user-id="${switched ? 'bob' : 'alice'}"></span></header><aside><button id="applyBtn" onclick="recordClick('wrong')">Quick Apply</button></aside><div id="applyJobJD"><button id="applyBtn" onclick="recordClick('foundit');this.textContent='Applied just now'">Quick Apply</button></div>`
      );
    }
    if (url.hostname === 'www.naukri.com') {
      if (!url.pathname.startsWith('/job-listings-'))
        return fixture(
          `<header><span data-user-id="alice"></span></header><article class="jobTuple"><a href="/job-listings-test-456">Test Analyst</a><a class="comp-name">Second</a>Quick Apply</article>`
        );
      return fixture(
        `<header><span data-user-id="alice"></span></header><div class="jd-header"><button id="apply-button" onclick="recordClick('naukri');this.textContent='Applied'">Quick Apply</button></div>`
      );
    }
    if (url.hostname === 'www.linkedin.com') {
      if (url.pathname.startsWith('/jobs/search'))
        return fixture(
          `<header><span data-user-id="alice"></span></header>
       <li><a href="/jobs/view/101/">Analyst</a><span class="artdeco-entity-lockup__subtitle">Alpha</span>Easy Apply</li>
       <li><a href="/jobs/view/102/">Analyst</a><span class="artdeco-entity-lockup__subtitle">External</span>Apply</li>`
        );
      return fixture(
        `<header><span data-user-id="alice"></span></header><div class="jobs-unified-top-card"><button class="jobs-apply-button" onclick="document.querySelector('dialog').showModal()">Easy Apply</button></div>
       <dialog class="jobs-easy-apply-modal"><button onclick="recordClick('linkedin');this.parentElement.close();document.querySelector('output').textContent='Application sent'">Submit application</button></dialog><output class="artdeco-toast-item__message"></output>`
      );
    }
    if (url.hostname === 'in.indeed.com') {
      if (url.pathname === '/jobs')
        return fixture(
          `<header><span data-user-id="alice"></span></header><li data-jk="abc1234567"><a class="jcs-JobTitle" href="/viewjob?jk=abc1234567">Analyst</a><span data-testid="company-name">Beta</span>Easily apply</li>`
        );
      return fixture(
        `<header><span data-user-id="alice"></span></header><div data-testid="job-header-actions"><a data-testid="viewjob-indeed-apply" href="https://smartapply.indeed.com/start?jk=abc1234567">Apply now</a></div>`
      );
    }
    if (url.hostname === 'smartapply.indeed.com') {
      if (url.pathname === '/start')
        return fixture(
          `<header><span data-user-id="alice"></span></header><main><button data-testid="continue-button" onclick="location.assign('/review?jk=abc1234567')">Continue</button></main>`
        );
      return fixture(
        `<header><span data-user-id="alice"></span></header><main><button onclick="recordClick('indeed');document.querySelector('output').textContent='Application submitted'">Submit application</button><output data-testid="application-confirmation"></output></main>`
      );
    }
    if (['www.iimjobs.com', 'www.hirist.tech'].includes(url.hostname)) {
      const board = url.hostname === 'www.iimjobs.com' ? 'iimjobs' : 'hirist';
      if (url.pathname.startsWith('/k/'))
        return fixture(
          `<header><span data-user-id="alice"></span></header><div class="joblist-card-v2"><a href="/j/analyst-301.html">Analyst</a><span class="company-name">Gamma</span></div>`
        );
      if (url.pathname === '/j/applied')
        return fixture(`<header><span data-user-id="alice"></span></header>`);
      return fixture(
        `<header><span data-user-id="alice"></span></header><div class="jd-header"><button onclick="recordClick('${board}');location.assign('/j/applied?jobId=301')">Apply</button></div>`
      );
    }
    return route.abort();
  });
  await worker.evaluate(
    ({ serverUrl, dashboardUrl }) =>
      globalThis.chrome.storage.sync.set({
        'jobfoundry-config': { serverUrl, dashboardUrl, apiKey: 'test', passiveMode: false },
      }),
    { serverUrl, dashboardUrl }
  );
  const dashboard = await context.newPage();
  await dashboard.goto(dashboardUrl);
  await dashboard.waitForFunction(() => sessionStorage.jf_extension_active === 'true');
  const opened = context.waitForEvent('page');
  await dashboard.evaluate(() => window.postMessage({ type: 'JF_OPEN_SPRAY' }, location.origin));
  const page = await opened;
  page.setDefaultTimeout(30000);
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
  assert.deepEqual(confirmed, ['www.naukri.com:456']);
  failSync = false;
  await page.reload();
  await page.locator('fieldset:enabled').waitFor();
  assert.deepEqual(clicks, ['foundit', 'naukri']);
  assert.deepEqual(confirmed, ['www.naukri.com:456', 'www.foundit.in:123']);
  await page.locator('[name=role]').fill('Analyst');
  await page.getByLabel('Foundit').uncheck();
  await page.getByLabel('Naukri').uncheck();
  for (const name of ['LinkedIn', 'Indeed India', 'IIMJobs', 'Hirist'])
    await page.getByLabel(name).check();
  await page.getByText('Preview matches').click();
  await page.locator('#review').click();
  assert.equal(await page.locator('li').count(), 4);
  await page.getByText('I accept the risk. Start applying').click();
  await page
    .getByText(/Finished. 4 confirmed/)
    .waitFor()
    .catch(async (e) => {
      console.log(await page.locator('section').innerText(), clicks);
      throw e;
    });
  assert.deepEqual(clicks.slice(2), ['linkedin', 'indeed', 'iimjobs', 'hirist']);
  assert.deepEqual(confirmed.slice(2), [
    'www.linkedin.com:101',
    'in.indeed.com:abc1234567',
    'www.iimjobs.com:301',
    'www.hirist.tech:301',
  ]);
  await page.reload();
  switched = true;
  await page.evaluate(() => localStorage.clear());
  await page.locator('[name=role]').fill('Analyst');
  await page.getByText('Preview matches').click();
  await page.locator('#review').click();
  await page.getByText('I accept the risk. Start applying').click();
  await page.getByText(/Portal account changed/).waitFor();
  assert.equal(clicks.length, 6);
  await page.getByText('Preview matches').click();
  await page.waitForFunction(async () =>
    Boolean((await globalThis.chrome.storage.session.get('sprayWorker')).sprayWorker)
  );
  await page.close();
  for (let i = 0; i < 20; i++) {
    if (
      !(await worker.evaluate(async () =>
        Boolean((await globalThis.chrome.storage.session.get('sprayWorker')).sprayWorker)
      ))
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(
    await worker.evaluate(
      async () => (await globalThis.chrome.storage.session.get('sprayWorker')).sprayWorker
    ),
    undefined
  );
  console.log(
    'Passed: dashboard launch, preview, cancellation, six portal submissions and confirmations.'
  );
} finally {
  await context.close();
}
