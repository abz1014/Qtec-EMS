/* Kept free of imports: the Events page (in the entry chunk) uses it. */
export type QuantityKey = 'kw' | 'v' | 'a' | 'hz' | 'pf';

/** Link to the Power & quantities page. `at` centres a +/- 1 h window on that instant. */
export function powerTrendHref(opts: {
  deviceIds?: string[];
  quantity?: QuantityKey;
  at?: string | number;
  from?: number;
  to?: number;
}): string {
  const q = new URLSearchParams();
  if (opts.deviceIds?.length) q.set('meters', opts.deviceIds.join(','));
  if (opts.quantity) q.set('qty', opts.quantity);
  if (opts.at !== undefined) {
    const ms = typeof opts.at === 'number' ? opts.at : Date.parse(opts.at);
    if (Number.isFinite(ms)) q.set('at', new Date(ms).toISOString());
  } else if (opts.from !== undefined && opts.to !== undefined) {
    q.set('from', new Date(opts.from).toISOString());
    q.set('to', new Date(opts.to).toISOString());
  }
  const s = q.toString();
  return `/trends/power${s ? `?${s}` : ''}`;
}
