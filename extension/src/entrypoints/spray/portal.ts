import { boardSearch, type boards } from './boards.ts';
export type Portal = 'Foundit' | 'Naukri' | keyof typeof boards;
export type Job = {
  title: string;
  company: string;
  url: string;
  key: string;
  account: string;
  confirmedAt?: number;
};
export function searchUrl(portal: Portal, title: string, place: string, page: number) {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  if (portal !== 'Foundit' && portal !== 'Naukri')
    return boardSearch(portal, title, place, page, slug(title));
  const query = slug(title) + '-jobs' + (place ? '-in-' + slug(place) : '');
  return portal === 'Foundit'
    ? 'https://www.foundit.in/search/' +
        query +
        '?quickApplyJob=show+quick+apply+job&start=' +
        (page - 1) * 20
    : 'https://www.naukri.com/' + query + (page > 1 ? '-' + page : '');
}

// Self-contained for scripting.executeScript. Recheck the tab's location on every call.
export function scan(expected: string, enableFilter: boolean) {
  const target = new URL(expected);
  const foundit = target.hostname === 'www.foundit.in';
  const jobs: Job[] = [];
  if (location.origin !== target.origin || location.pathname !== target.pathname) return jobs;
  if (foundit) {
    const filter = document.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Quick Apply filter"]'
    );
    if (!filter || filter.disabled) return jobs;
    if (!filter.checked) {
      if (enableFilter) filter.click();
      return jobs;
    }
    const params = new URLSearchParams(location.search);
    if (
      params.get('quickApplyJob')?.toLowerCase() !== 'show quick apply job' ||
      (params.get('start') ?? '0') !== target.searchParams.get('start')
    )
      return jobs;
  }
  const accountNode = document.querySelector<HTMLElement>(
    'header [data-user-id], nav [data-user-id], [data-testid="account-email"], .user-profile-email, .profile-email, .nI-gNb-drawer__email'
  );
  const accountId = accountNode?.dataset.userId?.trim();
  const email = accountNode?.textContent.trim().toLowerCase();
  const account = accountId ? 'id:' + accountId : email?.includes('@') ? email : undefined;
  if (!account || account.includes('*')) return jobs;
  const cards = document.querySelectorAll<HTMLElement>(
    foundit
      ? '.job-card__card,.cardContainer'
      : '.srp-jobtuple-wrapper,article.jobTuple,div[class*="min-h-[241px]"]'
  );
  for (const card of cards) {
    const text = card.innerText || card.textContent || '';
    if (
      /already applied|\bapplied\b|external site|company (site|website)/i.test(text) ||
      card.querySelector('.link-external-icon,.jd-link-external-icon,.job-applied-status__text')
    )
      continue;
    if (!foundit && !/quick\s+apply/i.test(text)) continue;
    const link = card.querySelector<HTMLAnchorElement>(
      foundit ? 'a[href*="/job/"]' : 'a[href*="/job-listings-"]'
    );
    const legacy = card.id ? card.id : (card.dataset.jobid ?? '');
    const href =
      link?.href ?? (foundit && /^\d+$/.test(legacy) ? location.origin + '/job/' + legacy : '');
    if (!href) continue;
    const url = new URL(href);
    const prefix = foundit ? '/job/' : '/job-listings-';
    if (url.origin !== location.origin || !url.pathname.startsWith(prefix)) continue;
    const slug = url.pathname.slice(prefix.length).replace(/\/$/, '');
    const id = slug.slice(slug.lastIndexOf('-') + 1);
    if (!/^[\w%+.-]+$/.test(slug) || !/^\d+$/.test(id)) continue;
    const anchorTitle = link?.textContent.trim();
    const title = anchorTitle
      ? anchorTitle
      : (card.querySelector('.jobTitle,h2,h3')?.textContent.trim() ?? '');
    const company = card
      .querySelector(
        '.jobCardCompany,.card-header__company-link,.companyName,.comp-name,a[class*="comp-name"],a[class*="subTitle"]'
      )
      ?.textContent.trim();
    if (title && company)
      jobs.push({
        title,
        company,
        url: url.origin + url.pathname,
        key: url.hostname + ':' + id,
        account,
      });
  }
  return jobs;
}

export function inspect(job: Job, mode: 'check' | 'click' | 'verify') {
  const target = new URL(job.url);
  if (location.origin !== target.origin) return 'wrong page';
  const foundit = target.hostname === 'www.foundit.in';
  const id = job.key.split(':')[1];
  if (
    foundit &&
    mode === 'verify' &&
    location.pathname === '/job-detail/applied-success' &&
    new URLSearchParams(location.search).get('id') === id
  )
    return 'confirmed';
  if (location.pathname !== target.pathname) return 'wrong page';
  if (mode !== 'verify') {
    const accountNode = document.querySelector<HTMLElement>(
      'header [data-user-id], nav [data-user-id], [data-testid="account-email"], .user-profile-email, .profile-email, .nI-gNb-drawer__email'
    );
    const accountId = accountNode?.dataset.userId?.trim();
    const email = accountNode?.textContent.trim().toLowerCase();
    const account = accountId ? 'id:' + accountId : email?.includes('@') ? email : undefined;
    if (!account || account !== job.account) return 'account changed';
  }
  if (
    document
      .querySelector('[role="dialog"],[aria-modal="true"],.chatbot_Drawer,iframe[src*="captcha"]')
      ?.getClientRects().length
  )
    return 'needs input';
  const section = document.querySelector<HTMLElement>(
    foundit
      ? '#applyJobJD,.jobMainInfoCard__applySection'
      : '[class*="styles_jhc__"],[class*="job-header"],.jd-header'
  );
  const status = section?.innerText ?? '';
  if (/applied just now|successfully applied|application submitted successfully/i.test(status))
    return mode === 'verify' ? 'confirmed' : 'already applied';
  if (/\bapplied\b|application sent/i.test(status))
    return mode === 'verify' &&
      !foundit &&
      /^applied$/i.test(
        section
          ?.querySelector<HTMLButtonElement>(
            'button[id*="apply-button"],button.apply-button,button[class*="apply-button"]'
          )
          ?.innerText.trim() ?? ''
      )
      ? 'confirmed'
      : 'already applied';
  if (mode === 'verify') return 'waiting';
  if (
    /external site|company (website|site)/i.test(status) ||
    section?.querySelector('.link-external-icon,.jd-link-external-icon')
  )
    return 'external';
  const button = section?.querySelector<HTMLButtonElement>(
    foundit
      ? 'button#applyBtn,button.jobMainInfoCard__applyButton'
      : 'button[id*="apply-button"],button.apply-button,button[class*="apply-button"]'
  );
  if (
    !button ||
    button.disabled ||
    button.getAttribute('aria-disabled') === 'true' ||
    !button.getClientRects().length
  )
    return 'waiting';
  if (!/^(quick|easy)\s+apply$/i.test(button.innerText.trim()) || button.closest('a,aside,article'))
    return 'not Quick Apply';
  if (mode === 'click') button.click();
  return 'ready';
}
