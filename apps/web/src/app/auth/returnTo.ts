/**
 * Only same-origin, absolute-path return targets are accepted (no open redirect). Backslashes and
 * control characters are refused anywhere: browsers drop tabs and newlines and treat a backslash
 * like a slash, so "/<TAB>/evil.example" or "/\evil.example" can become a protocol-relative URL.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
const FORBIDDEN = /[\\\u0000-\u001f\u007f]/;

export function safeReturnTo(raw: string | null | undefined, fallback = '/dashboards'): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return fallback;
  if (FORBIDDEN.test(raw)) return fallback;
  try {
    if (new URL(raw, 'http://return.invalid').origin !== 'http://return.invalid') return fallback;
  } catch {
    return fallback;
  }
  if (raw === '/login' || raw.startsWith('/login?')) return fallback;
  return raw;
}

export function loginUrl(current: string): string {
  return `/login?returnTo=${encodeURIComponent(current)}`;
}
