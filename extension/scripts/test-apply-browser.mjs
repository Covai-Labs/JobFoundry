import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

async function verifyTheme(sidebar, colorScheme) {
  await sidebar.emulateMedia({ colorScheme });
  if (process.env.APPLY_SCREENSHOTS)
    await sidebar.screenshot({
      path: resolve(process.env.APPLY_SCREENSHOTS, colorScheme + '.png'),
      fullPage: true,
    });
  assert.equal(
    await sidebar.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true
  );
  assert.equal(
    await sidebar
      .locator('#apply-review')
      .evaluate((el) => getComputedStyle(el).color === getComputedStyle(document.body).color),
    true
  );
}

async function verifyScreening(sidebar, page, review) {
  const question = 'Describe your experience';
  await page.evaluate((question) => {
    for (const text of [
      question,
      'Salary expectations based on experience',
      'Do you need visa sponsorship?',
    ]) {
      const label = document.createElement('label');
      label.append(text, document.createElement('textarea'));
      document.querySelector('form').append(label);
    }
  }, question);
  let calls = 0;
  await sidebar.route('**/jobs/2/copilot/screening', (route) => {
    const body = route.request().postDataJSON();
    assert.deepEqual(body, { question, jobUrl: page.url() });
    calls++;
    return calls === 1
      ? route.fulfill({ status: 502 })
      : route.fulfill({ json: { answer: 'Built a queue' } });
  });
  const panel = sidebar.locator('#apply-review');
  const click = async (text) => panel.getByText(text, { exact: true }).evaluate((el) => el.click());
  const open = async () => {
    await review();
    await panel.getByText(/Screening answers ·/).evaluate((el) => el.click());
  };
  await open();
  const input = panel.getByLabel(question, { exact: true });
  assert.equal(await panel.locator('.screening textarea').count(), 1);
  await click('Draft with Copilot');
  await panel.getByText(/Copilot unavailable/).waitFor({ state: 'attached' });
  await click('Draft with Copilot');
  await panel.getByText(/Check these résumé excerpts/).waitFor({ state: 'attached' });
  assert.equal(await input.inputValue(), 'Built a queue');
  await verifyTheme(sidebar, 'light');
  await verifyTheme(sidebar, 'dark');
  const approval = 'I verified this answer. Include it.';
  await click(approval);
  await input.fill('Edited by candidate');
  const insert = 'Insert checked answers';
  assert.equal(await panel.getByText(insert).isDisabled(), true);
  await click('Save for reuse');
  await panel.getByText(/Saved in this browser/).waitFor({ state: 'attached' });
  await page.bringToFront();
  await open();
  await click('Load saved answer');
  await panel.getByText(/Review this saved/).waitFor({ state: 'attached' });
  assert.equal(await input.inputValue(), 'Edited by candidate');
  await click(approval);
  await page.getByLabel(question).evaluate((el) => {
    el.parentElement.firstChild.textContent = 'Describe your other projects';
  });
  await click(insert);
  await panel.getByText(/Verified 0 of 1/).waitFor({ state: 'attached' });
  assert.equal(await page.locator('textarea').first().inputValue(), '');
  await open();
  const manual = panel.getByLabel('Describe your other projects');
  await manual.fill('Manual response');
  await page.bringToFront();
  await click(approval);
  await click(insert);
  await panel.getByText(/Verified 1 of 1/).waitFor({ state: 'attached' });
  assert.equal(await page.locator('textarea').first().inputValue(), 'Manual response');
  assert.equal(calls, 2);
  await click('Saved screening answers');
  await panel.getByText('Delete saved answer').waitFor({ state: 'attached' });
  const stored = panel.getByLabel('describe your experience', { exact: true });
  await stored.fill('Updated answer');
  await panel.getByText('Update saved answer').evaluate((button) => {
    const original = Storage.prototype.setItem;
    try {
      Storage.prototype.setItem = () => {
        throw new DOMException('Storage full', 'QuotaExceededError');
      };
      button.click();
    } finally {
      Storage.prototype.setItem = original;
    }
  });
  assert.equal(await stored.inputValue(), 'Updated answer');
  await click('Save failed. Retry');
  await panel.getByText('Saved', { exact: true }).waitFor({ state: 'attached' });
  await click('Delete saved answer');
  assert.equal(await panel.getByText('Delete saved answer').count(), 0);
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('textarea')) el.parentElement.remove();
  });
}

async function verifyFill(sidebar, page, review) {
  const plan = sidebar.locator('.fill-plan');
  assert.equal(await plan.count(), 0);
  await sidebar.route('https://dashboard.invalid/base/api/v1/resumes/active', (route) =>
    route.fulfill({
      json: {
        resume: {
          resume: {
            basics: {
              name: 'Test Candidate',
              email: 'test@example.org',
              phone: '5551234567',
              location: { city: 'Chennai' },
            },
          },
        },
      },
    })
  );
  const pdf = '%PDF-1.7\nfixture\n%%EOF';
  await sidebar.route(
    'https://dashboard.invalid/base/api/v1/jobs/2/artifacts/resume.pdf',
    (route) => route.fulfill({ body: pdf, contentType: 'application/pdf' })
  );
  await sidebar.locator('#apply-job').selectOption('2');
  await page.bringToFront();
  await page.evaluate(() => {
    const placeholder = document.querySelector('select').options[0];
    placeholder.disabled = true;
    placeholder.value = 'choose-city';
    placeholder.selected = true;
    for (const name of ['Full name', 'Phone']) {
      const label = document.createElement('label');
      label.append(name, document.createElement('input'));
      document.querySelector('form').append(label);
    }
    document.querySelector('form').addEventListener('submit', (event) => {
      event.preventDefault();
      document.body.dataset.submitted = 'yes';
    });
  });
  await review();
  await plan.getByText('Preview autofill').evaluate((el) => el.click());
  const fill = plan.getByText('Fill selected fields');
  await fill.waitFor({ state: 'attached' });
  assert.equal(await fill.isDisabled(), true);
  assert.equal(await plan.locator('input').count(), 4);
  assert.equal(await page.locator('select').inputValue(), 'choose-city');
  assert.equal(await page.locator('input[type=file]').inputValue(), '');
  await plan.getByLabel(/City/).evaluate((el) => el.click());
  await plan.getByLabel(/Attach resume/).evaluate((el) => el.click());
  await plan.getByLabel(/Full name/).evaluate((el) => el.click());
  await verifyTheme(sidebar, 'light');
  await verifyTheme(sidebar, 'dark');
  await page.getByLabel('Full name').fill('Existing answer');
  await fill.evaluate((el) => el.click());
  await sidebar.getByText(/Verified 2 of 3/).waitFor({ state: 'attached' });
  assert.equal(await page.getByLabel('Full name').inputValue(), 'Existing answer');
  assert.equal(await page.getByLabel('Phone').inputValue(), '');
  assert.equal(await page.locator('select').inputValue(), 'Chennai');
  assert.equal(await page.locator('input[type=file]').evaluate((el) => el.files[0].text()), pdf);
  assert.equal(await page.locator('body').getAttribute('data-submitted'), null);
  // A real selection made after preview must still win.
  await page.locator('select').evaluate((el) => {
    el.selectedIndex = 0;
  });
  await review();
  await plan.getByText('Preview autofill').evaluate((el) => el.click());
  await plan.getByLabel(/City/).evaluate((el) => el.click());
  await page.locator('select').selectOption('Mumbai');
  await fill.evaluate((el) => el.click());
  await sidebar.getByText(/Verified 0 of 1/).waitFor({ state: 'attached' });
  assert.equal(await page.locator('select').inputValue(), 'Mumbai');
  // A later step can replace an approved control with an unrelated question.
  await review();
  await plan.getByText('Preview autofill').evaluate((el) => el.click());
  await plan.getByLabel(/Phone/).evaluate((el) => el.click());
  await page.getByLabel('Phone').evaluate((el) => {
    el.parentElement.firstChild.textContent = 'Contact of reference';
  });
  await fill.evaluate((el) => el.click());
  await sidebar.getByText(/Verified 0 of 1/).waitFor({ state: 'attached' });
  assert.equal(await page.getByLabel('Contact of reference').inputValue(), '');
}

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
      <label>Password<input type="password" hidden value="secret"></label>
      <label>City<select required><option value="">Choose</option><option>Chennai</option><option>Mumbai</option></select></label>
      <label>Resume<input type="file" required></label>
      <button type="submit">Submit</button>
    </form>`,
        })
      : route.abort()
  );
  await page.goto(url);
  assert.equal(await page.locator('[data-co-field]').count(), 0);
  const { fields } = await worker.evaluate(async (url) => {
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
  const sidebar = await context.newPage();
  await sidebar.setViewportSize({ width: 340, height: 760 });
  sidebar.setDefaultTimeout(4500);
  await worker.evaluate(() =>
    globalThis.chrome.storage.sync.set({
      'jobfoundry-config': {
        serverUrl: 'https://dashboard.invalid/base///',
        apiKey: 'fixture',
        passiveMode: false,
      },
    })
  );
  await sidebar.route('https://dashboard.invalid/base/api/v1/jobs?**', (route) =>
    route.fulfill({
      json: {
        jobs: [
          { id: '1', title: 'Engineer', company: 'Fixture', status: 'applied', url },
          { id: '2', title: 'Engineer', company: 'Fixture', status: 'tailored', url },
        ],
        total: 2,
      },
    })
  );
  await sidebar.goto(new URL('/sidepanel.html', worker.url()).href);
  await sidebar.locator('#apply-review > summary').click();
  await sidebar.getByLabel('Find a tracked job').fill('Engineer');
  await sidebar.locator('#apply-search button').click();
  await sidebar.getByLabel('Tracked job', { exact: true }).selectOption('1');
  await page.bringToFront();
  const review = async () => {
    await sidebar.locator('#apply-scan').evaluate((button) => button.click());
    await sidebar.waitForFunction(() => !document.querySelector('#apply-scan').disabled, null, {
      polling: 100,
    });
  };
  await review();
  const rows = sidebar.locator('#apply-fields li');
  assert.equal(await rows.count(), 3, await sidebar.locator('#apply-message').textContent());
  assert.match(await rows.first().textContent(), /Filled/);
  assert.match(await rows.last().textContent(), /Missing/);
  assert.match(await sidebar.locator('#apply-warning').textContent(), /Already marked applied/);
  await verifyTheme(sidebar, 'light');
  await verifyTheme(sidebar, 'dark');
  assert.match(await rows.nth(1).textContent(), /Missing/);
  await verifyFill(sidebar, page, review);
  await verifyScreening(sidebar, page, review);
  await sidebar.locator('#apply-job').selectOption('1');
  await page.bringToFront();
  await page
    .locator('select')
    .evaluate((el) => el.add(new Option('Choose not to disclose', 'decline', true, true)));
  await review();
  assert.match(await rows.nth(1).textContent(), /Filled/);
  await page.locator('input[type=password]').evaluate((el) => (el.hidden = false));
  await review();
  assert.equal(await rows.count(), 0);
  assert.match(await sidebar.locator('#apply-message').textContent(), /Sign in/);
  await page.evaluate(() => {
    const captcha = document.createElement('div');
    captcha.className = 'h-captcha';
    captcha.textContent = 'Complete challenge';
    document.body.replaceChildren(captcha);
  });
  await review();
  assert.match(await sidebar.locator('#apply-message').textContent(), /CAPTCHA/);
  assert.equal(await rows.count(), 0);
  await page.evaluate(() => {
    const label = document.createElement('label');
    label.append('Phone', document.createElement('input'));
    const completed = document.createElement('input');
    completed.type = 'hidden';
    completed.name = 'h-captcha-response';
    completed.value = 'fixture';
    document.body.append(completed, label);
  });
  await review();
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().textContent(), /Phone/);
  await page.unrouteAll();
  const fixtures = new Map([
    ['jobs.lever.co', 'lever.html'],
    ['employer.invalid', 'employer.html'],
    ['jobs.ashbyhq.com', 'ashby.html'],
  ]);
  await page.route('**/*', (route) => {
    const file = fixtures.get(new URL(route.request().url()).hostname);
    if (!file) return route.abort();
    return route.fulfill({ path: resolve(import.meta.dirname, '../test/fixtures/apply', file) });
  });
  await page.goto('https://employer.invalid/jobs');
  const frame = page.frameLocator('iframe');
  await frame.getByText('Continue').waitFor();
  await review();
  assert.match(await sidebar.locator('#apply-message').textContent(), /^jobs\.lever\.co · /);
  await page.evaluate(() => {
    const login = document.createElement('input');
    login.type = 'password';
    document.body.append(login);
  });
  await review();
  assert.match(await sidebar.locator('#apply-message').textContent(), /Sign in/);
  assert.equal(await rows.count(), 0);
  await page.locator('input[type=password]').evaluate((el) => el.remove());
  await frame.getByText('Continue').click();
  await frame.getByText('Portfolio').waitFor();
  await review();
  assert.match(await sidebar.locator('#apply-message').textContent(), /^jobs\.ashbyhq\.com · /);
  assert.match(await sidebar.locator('#apply-warning').textContent(), /Different posting/);
  assert.equal(await rows.count(), 1);
  // Exercise the toolbar popup document with the employer tab still active.
  const popup = await context.newPage();
  popup.setDefaultTimeout(4500);
  await popup.goto(new URL('/popup.html', worker.url()).href);
  await popup.locator('#apply-review > summary').click();
  await page.bringToFront();
  await popup.locator('#apply-scan').evaluate((button) => button.click());
  await popup.locator('#apply-fields li').waitFor({ state: 'attached' });
  assert.match(await popup.locator('#apply-fields').textContent(), /Portfolio/);
  assert.match(await popup.locator('#apply-warning').textContent(), /No tracked job/);
  assert.equal(await frame.locator('input').inputValue(), '');
  await page.evaluate(() => {
    const extra = document.createElement('iframe');
    extra.src = 'https://jobs.lever.co/acme/other/apply';
    document.body.append(extra);
  });
  await page.frameLocator('iframe').last().getByText('Continue').waitFor();
  await review();
  assert.match(await sidebar.locator('#apply-message').textContent(), /Multiple forms/);
  assert.equal(await rows.count(), 0);
  // Simulate a disappearing second frame after the first one supplied valid fields.
  await sidebar.evaluate(() => {
    const tabs = globalThis.chrome.tabs;
    const send = tabs.sendMessage;
    let inspected = 0;
    tabs.sendMessage = function (tabId, message, options, respond) {
      if (message.type === 'content:inspectApplicationForm' && ++inspected === 2) {
        tabs.sendMessage = send;
        respond(undefined);
        return;
      }
      send.call(tabs, tabId, message, options, respond);
    };
  });
  await review();
  assert.match(await sidebar.locator('#apply-message').textContent(), /cannot be inspected/);
  assert.equal(await rows.count(), 0);
  await page.locator('iframe').evaluateAll((frames) => frames.forEach((frame) => frame.remove()));
  await review();
  assert.match(await sidebar.locator('#apply-message').textContent(), /No accessible application/);
  assert.equal(await rows.count(), 0);
  console.log('Bundled Apply extraction, popup and sidebar passed in Chromium.');
} finally {
  await context.close();
}
