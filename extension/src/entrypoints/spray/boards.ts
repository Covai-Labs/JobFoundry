import type { Job } from './portal.ts';

export const boards = {
  LinkedIn: 'www.linkedin.com',
  Indeed: 'in.indeed.com',
  IIMJobs: 'www.iimjobs.com',
  Hirist: 'www.hirist.tech',
};
const boardHosts = new Map<keyof typeof boards, string>([
  ['LinkedIn', boards.LinkedIn],
  ['Indeed', boards.Indeed],
  ['IIMJobs', boards.IIMJobs],
  ['Hirist', boards.Hirist],
]);
export function boardSearch(
  portal: keyof typeof boards,
  title: string,
  place: string,
  page: number,
  slug: string
) {
  const base = 'https://' + (boardHosts.get(portal) ?? '');
  if (portal === 'LinkedIn')
    return (
      base +
      '/jobs/search/?' +
      new URLSearchParams({
        keywords: title,
        location: place,
        f_AL: 'true',
        start: String((page - 1) * 25),
      }).toString()
    );
  if (portal === 'Indeed')
    return (
      base +
      '/jobs?' +
      new URLSearchParams({ q: title, l: place, start: String((page - 1) * 10) }).toString()
    );
  return base + '/k/' + slug + '-jobs?page=' + page;
}

// These functions are serialised into an isolated world by scripting.executeScript.
export function scanBoard(expected: string, place: string) {
  const target = new URL(expected);
  const jobs: Job[] = [];
  if (location.origin !== target.origin || location.pathname !== target.pathname) return jobs;
  const linked = location.hostname === 'www.linkedin.com';
  const indeed = location.hostname === 'in.indeed.com';
  const accountNode = document.querySelector<HTMLElement>(
    'header [data-user-id],nav [data-user-id],[data-testid="account-email"],.profile-email,.gnav-AccountMenu-email,[data-gnav-element-name="AccountMenu"] [data-email]'
  );
  const accountId = accountNode?.dataset.userId?.trim();
  const email = (accountNode?.dataset.email ?? accountNode?.textContent)?.trim().toLowerCase();
  const profile = document.querySelector<HTMLAnchorElement>(
    'nav a[href*="/in/"],.global-nav__me a[href*="/in/"]'
  );
  const account = accountId
    ? 'id:' + accountId
    : email?.includes('@')
      ? email
      : linked && profile?.origin === location.origin
        ? profile.pathname
        : undefined;
  if (!account || account.includes('*')) return jobs;
  const selector = linked
    ? 'a[href*="/jobs/view/"]'
    : indeed
      ? 'a.jcs-JobTitle,a[href*="jk="]'
      : 'a[href*="/j/"],a[href*="/job/"]';
  for (const link of document.querySelectorAll<HTMLAnchorElement>(selector)) {
    if (!link.href || link.origin !== location.origin) continue;
    const card = link.closest<HTMLElement>(
      linked
        ? '.job-card-container,.job-card-list__entity,li'
        : indeed
          ? '.cardOutline,td.resultContent,[data-testid="slider_item"],li'
          : '.joblist-card-v2,.job-tuple,.jobCard,.job-item,tr,div[class*="card"],div[class*="jobTuple"]'
    );
    if (!card) continue;
    const text = card.innerText;
    if (/\bapplied\b|external site|company (site|website)/i.test(text)) continue;
    if (linked && !/easy apply/i.test(text)) continue;
    if (indeed && !/easily apply/i.test(text)) continue;
    if (!linked && !indeed && place && !text.toLowerCase().includes(place.toLowerCase())) continue;
    let id = '',
      url = '';
    if (indeed) {
      id = card.dataset.jk ?? new URL(link.href).searchParams.get('jk') ?? '';
      if (!/^[a-z0-9]{8,64}$/i.test(id)) continue;
      url = location.origin + '/viewjob?jk=' + id;
    } else {
      const path = link.pathname.replace(/\/$/, '');
      const parts = path.split('/');
      if (
        linked
          ? !path.startsWith('/jobs/view/') || parts.length !== 4
          : !['j', 'job'].includes(parts[1] ?? '') || parts.length !== 3
      )
        continue;
      id =
        path
          .split('/')
          .pop()
          ?.replace(/\.html$/, '')
          .split('-')
          .pop() ?? '';
      if (!/^\d+$/.test(id)) continue;
      url = location.origin + link.pathname;
    }
    const titleNode =
      link.querySelector('strong,.joblist__title-text,[data-testid="job_title"],h2,h3') ?? link;
    let title = titleNode.textContent.trim();
    const employer = card.querySelector(
      '.job-card-container__primary-description,.artdeco-entity-lockup__subtitle,[data-testid="company-name"],.companyName,.company-name,.comp-name,.joblist__company,[data-testid="company_name"],span[class*="company"]'
    );
    let company = employer?.textContent.trim();
    if (!company && !linked && !indeed && title.includes(' - ')) {
      const separator = title.indexOf(' - ');
      company = title.slice(0, separator).trim();
      title = title.slice(separator + 3).trim();
    }
    if (title && company)
      jobs.push({ title, company, url, key: location.hostname + ':' + id, account });
  }
  return jobs;
}

export function inspectBoard(job: Job, mode: 'check' | 'click' | 'verify' | 'submit' | 'continue') {
  const target = new URL(job.url);
  const linked = target.hostname === 'www.linkedin.com';
  const indeed = target.hostname === 'in.indeed.com';
  const id = job.key.split(':')[1];
  const params = new URLSearchParams(location.search);
  const wizard = indeed && location.origin === 'https://smartapply.indeed.com';
  if (!wizard && location.origin !== target.origin) return 'wrong page';
  if (
    !linked &&
    !indeed &&
    mode === 'verify' &&
    ['/job/applied', '/j/applied'].includes(location.pathname) &&
    params.get('jobId') === id
  )
    return 'confirmed';
  if (wizard) {
    if (
      (params.get('jk') ??
        params.get('jobKey') ??
        document.querySelector('[data-jk]')?.getAttribute('data-jk')) !== id
    )
      return 'needs input';
  } else if (
    location.pathname !== target.pathname ||
    (indeed && params.get('jk') !== id) ||
    (linked && params.has('currentJobId') && params.get('currentJobId') !== id)
  )
    return 'wrong page';
  const accountNode = document.querySelector<HTMLElement>(
    'header [data-user-id],nav [data-user-id],[data-testid="account-email"],.profile-email,.gnav-AccountMenu-email,[data-gnav-element-name="AccountMenu"] [data-email]'
  );
  const accountId = accountNode?.dataset.userId?.trim();
  const email = (accountNode?.dataset.email ?? accountNode?.textContent)?.trim().toLowerCase();
  const profile = document.querySelector<HTMLAnchorElement>(
    'nav a[href*="/in/"],.global-nav__me a[href*="/in/"]'
  );
  const account = accountId
    ? 'id:' + accountId
    : email?.includes('@')
      ? email
      : linked && profile?.origin === location.origin
        ? profile.pathname
        : undefined;
  const root = document.querySelector<HTMLElement>(
    linked
      ? '.jobs-unified-top-card,.job-details-jobs-unified-top-card,.jobs-details__main-content'
      : indeed
        ? '[data-testid="job-header-actions"],.jobsearch-JobInfoHeader'
        : '.jd-header,.job-details-header,[data-testid="job-header"],.job-detail,.jobDetails'
  );
  const feedback = document.querySelector<HTMLElement>(
    '.jobs-s-apply__application-link,.artdeco-inline-feedback__message,.artdeco-toast-item__message,[data-testid="success-alert"],.MuiAlert-standardSuccess,[data-testid="application-confirmation"]'
  );
  const message = feedback?.innerText ?? '';
  const applied =
    /application (was |has been )?(sent|submitted)|applied successfully|you have applied|you applied/i.test(
      message
    ) ||
    Array.from(root?.querySelectorAll('button') ?? []).some((el) =>
      /^applied$/i.test(el.innerText.trim())
    );
  const accountMismatch = !account || account !== job.account;
  if ((mode === 'check' || mode === 'click') && accountMismatch) return 'account changed';
  if (applied) return mode === 'verify' ? 'confirmed' : 'already applied';
  if (accountMismatch) return 'account changed';
  if (
    document.querySelector(
      'iframe[src*="captcha"],.ia-Questions-item,[data-testid="questions-form"],.jobs-easy-apply-form-section__grouping input:invalid'
    )
  )
    return 'needs input';
  const dialog = document.querySelector<HTMLElement>(
    linked
      ? '.jobs-easy-apply-modal,.artdeco-modal[role="dialog"]'
      : indeed
        ? '[data-testid="smartapply"],.ia-BasePage, [role="dialog"]'
        : '[role="dialog"]'
  );
  const panel = wizard ? document.querySelector('main') : dialog;
  if (panel?.getClientRects().length) {
    if (mode === 'check' || mode === 'click' || (!linked && !indeed)) return 'needs input';
    if (
      panel.querySelector(
        'input:invalid,select:invalid,textarea:invalid,[aria-invalid="true"],input[type="checkbox"]:not(:checked),[role="alert"],textarea'
      )
    )
      return 'needs input';
    const buttons = Array.from(panel.querySelectorAll('button')).filter(
      (b) => b.getClientRects().length && !b.disabled && b.getAttribute('aria-disabled') !== 'true'
    );
    const submit = buttons.find((b) => /^submit application$/i.test(b.innerText.trim()));
    const next = buttons.find((b) =>
      /^(next|continue|review|review your application)$/i.test(b.innerText.trim())
    );
    if (submit && next) return 'needs input';
    if (submit) {
      if (mode === 'submit') {
        submit.click();
        return 'submitted';
      }
      return 'review';
    }
    if (
      indeed &&
      next?.matches('[data-testid="continue-button"],button[id^="hp-continue-button"]')
    ) {
      if (mode === 'continue') {
        next.click();
        return 'continued';
      }
      return 'next';
    }
    return 'needs input';
  }
  if (mode === 'verify') return 'waiting';
  if (mode !== 'check' && mode !== 'click') return 'needs input';
  if (!root) return 'waiting';
  if (/external site|company (website|site)|already applied/i.test(root.innerText))
    return 'external';
  const selector = linked
    ? 'button.jobs-apply-button,button[data-test-job-apply-button],.jobs-apply-button--top-card button'
    : indeed
      ? 'button[data-testid="apply-button"],[data-testid="viewjob-indeed-apply"]'
      : 'button,div[role="button"]';
  const labels = linked
    ? /^easy apply$/i
    : indeed
      ? /^(apply now|easily apply|apply on indeed)$/i
      : /^(apply|apply now|quick apply|easy apply)$/i;
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (b) =>
      b.getClientRects().length &&
      !b.matches(':disabled,[aria-disabled="true"]') &&
      !b.closest('aside,.job-card-container,.joblist-card-v2') &&
      labels.test(b.innerText.trim())
  );
  if (candidates.length !== 1) return 'waiting';
  const button = candidates[0];
  const anchor = button.closest('a');
  if (
    anchor &&
    (!indeed ||
      anchor.origin !== 'https://smartapply.indeed.com' ||
      new URL(anchor.href).searchParams.get('jk') !== id)
  )
    return 'external';
  if (mode === 'click') {
    if (anchor) location.assign(anchor.href);
    else button.click();
  }
  return 'ready';
}
