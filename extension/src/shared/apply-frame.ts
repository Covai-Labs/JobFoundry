// Runs in each accessible document via scripting.executeScript. Keep this
// function self-contained. Only a stop reason or eligibility leaves the frame.
export function checkApplicationFrame() {
  const visible = (selector: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(selector)).some(
      (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
    );
  if (visible('input[type=password],input[autocomplete="one-time-code"]')) return 'login';
  const widgets = [
    ['.g-recaptcha, iframe[src*="recaptcha"]', 'g-recaptcha-response'],
    ['.h-captcha, iframe[src*="hcaptcha"]', 'h-captcha-response'],
    ['.cf-turnstile, iframe[src*="challenges.cloudflare.com"]', 'cf-turnstile-response'],
  ] as const;
  for (const [selector, name] of widgets) {
    if (!visible(selector)) continue;
    const responses = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      `input[name="${name}"],textarea[name="${name}"]`
    );
    if (!responses.length || Array.from(responses).some((el) => !el.value.trim())) return 'captcha';
  }
  if (
    location.protocol === 'https:' &&
    /\.(greenhouse\.io|lever\.co|ashbyhq\.com)$/.test(location.hostname)
  )
    return 'application';
  return 'other';
}
