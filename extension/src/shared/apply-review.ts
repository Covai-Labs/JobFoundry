// Only recognize the public application URL patterns exercised by this feature.
// A handoff between unrelated URLs needs human confirmation.
export function postingKey(raw: string) {
  try {
    const { protocol, hostname, pathname, searchParams } = new URL(raw);
    if (protocol !== 'https:') return null;
    if (/^(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io$/.test(hostname)) {
      const m = /^\/([^/]+)\/jobs\/(\d+)\/?$/.exec(pathname);
      if (m) return 'greenhouse/' + m[1] + '/' + m[2];
      if (
        pathname === '/embed/job_app' &&
        searchParams.get('for') &&
        /^\d+$/.test(searchParams.get('token') ?? '')
      ) {
        return 'greenhouse/' + searchParams.get('for') + '/' + searchParams.get('token');
      }
    }
    const m = /^\/([^/]+)\/([^/]+)(?:\/(?:apply|application))?\/?$/.exec(pathname);
    if (m && /^(?:jobs(?:\.eu)?\.lever\.co|jobs\.ashbyhq\.com)$/.test(hostname))
      return hostname + '/' + m[1] + '/' + m[2];
  } catch {
    // The tracker can contain manually entered jobs without a valid URL.
  }
  return null;
}

export type TrackedJob = {
  id: string;
  title: string;
  company: string;
  status: string;
  url: string;
};
export function jobWarning(job: TrackedJob, current: string) {
  const saved = postingKey(job.url);
  const warnings = [];
  if (job.status === 'applied') warnings.push('Already marked applied.');
  if (!saved || !current) warnings.push('Cannot verify this posting. Check the employer and role.');
  else if (saved !== current) warnings.push('Different posting. Check your selected job.');
  return warnings.join(' ');
}
