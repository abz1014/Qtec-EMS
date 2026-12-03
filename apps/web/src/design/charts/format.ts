/** Tooltip/axis helpers: tabular numbers with units, period and timezone subtitle. */
const nf = (v: number, digits = 1) =>
  v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });

export function formatValue(v: number | null | undefined, unit = '', digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'No data';
  return unit ? `${nf(v, digits)} ${unit}` : nf(v, digits);
}

export const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

interface TipItem {
  seriesName?: string;
  value?: unknown;
  marker?: string;
  axisValueLabel?: string;
}

/** Tooltip formatter: right-aligned tabular-nums values with units; nulls read "No data". */
export function tooltipFormatter(unit = '', digits = 1) {
  return (params: unknown): string => {
    const items = (Array.isArray(params) ? params : [params]) as TipItem[];
    const head = items[0]?.axisValueLabel ? `<div>${esc(items[0].axisValueLabel)}</div>` : '';
    const rows = items
      .map((it) => {
        const raw = Array.isArray(it.value) ? it.value[it.value.length - 1] : it.value;
        const num = typeof raw === 'number' ? raw : null;
        return (
          `<div style="display:flex;justify-content:space-between;gap:16px">` +
          `<span>${it.marker ?? ''}${esc(it.seriesName ?? '')}</span>` +
          `<span style="font-variant-numeric:tabular-nums;font-weight:600">${esc(formatValue(num, unit, digits))}</span></div>`
        );
      })
      .join('');
    return head + rows;
  };
}

/** "Today 00:00–16:25 · Asia/Karachi" */
export function periodSubtitle(opts: {
  label: string;
  from?: Date;
  to?: Date;
  timeZone: string;
  locale?: string;
}): string {
  const { label, from, to, timeZone, locale = 'en-GB' } = opts;
  if (!from || !to) return `${label} · ${timeZone}`;
  const f = (d: Date) =>
    new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
    }).format(d);
  return `${label} ${f(from)}\u2013${f(to)} · ${timeZone}`;
}
