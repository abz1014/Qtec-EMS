/** Preset colours. Mirrors `EMS.colors()` of the approved mockup (charts.js): CSS custom properties with defaults. */
export interface PresetColors {
  brand: string;
  dark: string;
  light: string;
  series: string[];
  text: string;
  grid: string;
  axis: string;
  hi: string;
  med: string;
  lo: string;
}

/** Defaults are the mockup's own fallbacks (used when a custom property is not defined). */
export const PRESET_FONT = 'Segoe UI, Arial, sans-serif';

export function readPresetColors(root?: Element): PresetColors {
  const el = root ?? document.documentElement;
  const cs = getComputedStyle(el);
  const v = (n: string, d: string) => (cs.getPropertyValue(n) || '').trim() || d;
  return {
    brand: v('--brand', '#2E9E48'),
    dark: v('--brand-dark', '#1F7A35'),
    light: v('--brand-light', '#A9D8B3'),
    series: [
      v('--s1', '#2E9E48'),
      v('--s2', '#3E78C2'),
      v('--s3', '#E6A423'),
      v('--s4', '#6B7788'),
      v('--s5', '#8A63C9'),
      v('--s6', '#1F9E9A'),
    ],
    text: '#6b7280',
    grid: '#e6e9ed',
    axis: '#c9ced6',
    hi: v('--p-hi', '#DA5A5A'),
    med: v('--p-med', '#E6A423'),
    lo: v('--p-lo', '#4F86D9'),
  };
}

/** Mockup `nf`: en-US, 2 decimals under 10, none above; '-' for null. */
export function nf(n: number | null | undefined): string {
  return n == null
    ? '-'
    : Number(n).toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) < 10 ? 2 : 0 });
}

/** HTML-escapes a string put into an ECharts tooltip formatter (names come from user data: meters, areas, events). */
export function esc(v: unknown): string {
  return String(v).replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  );
}
