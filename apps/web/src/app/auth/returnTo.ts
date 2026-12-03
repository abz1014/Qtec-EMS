/** Only same-origin, absolute-path return targets are accepted (no open redirect). */
export function safeReturnTo(raw: string | null | undefined, fallback = '/dashboards'): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\'))
    return fallback;
  if (raw === '/login' || raw.startsWith('/login?')) return fallback;
  return raw;
}

export function loginUrl(current: string): string {
  return `/login?returnTo=${encodeURIComponent(current)}`;
}
