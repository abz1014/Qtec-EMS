/** Chart palette resolved from design tokens (CSS variables). Pure given a reader, so it is testable. */
export interface ChartPalette {
  ink: string;
  muted: string;
  surface: string;
  grid: string;
  hairline: string;
  brand: string;
  ok: string;
  warn: string;
  bad: string;
  nd: string;
  info: string;
  series: string[];
}

export type VarReader = (name: string) => string;

const FALLBACK: Record<string, string> = {
  '--ink': '#1a2230',
  '--muted': '#5f6b7d',
  '--surface': '#ffffff',
  '--hairline-soft': 'rgba(16,24,40,0.06)',
  '--hairline': 'rgba(16,24,40,0.1)',
  '--brand': '#ee7a12',
  '--ok': '#2e9d63',
  '--warn': '#c98c14',
  '--bad': '#d14b4b',
  '--nd': '#728095',
  '--info': '#3f82db',
  '--s1': '#3e78c2',
  '--s2': '#1f9e9a',
  '--s3': '#8a63c9',
  '--s4': '#6b7788',
  '--s5': '#c2457a',
  '--s6': '#7f8f1f',
};

export const readCssVar: VarReader = (name) => {
  if (typeof document === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
};

/** Every CSS variable buildPalette reads; the guard test checks each exists in design/tokens.css. */
export const PALETTE_VARS = Object.keys(FALLBACK);

export function buildPalette(read: VarReader = readCssVar): ChartPalette {
  const v = (n: string) => read(n) || FALLBACK[n] || '#888888';
  return {
    ink: v('--ink'),
    muted: v('--muted'),
    surface: v('--surface'),
    grid: v('--hairline-soft'),
    hairline: v('--hairline'),
    brand: v('--brand'),
    ok: v('--ok'),
    warn: v('--warn'),
    bad: v('--bad'),
    nd: v('--nd'),
    info: v('--info'),
    series: ['--s1', '--s2', '--s3', '--s4', '--s5', '--s6'].map(v),
  };
}

/** ECharts theme object: no frames, faint dashed grid, tabular tooltip. */
export function buildEChartsTheme(p: ChartPalette) {
  const axis = {
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { color: p.muted, fontSize: 11 },
    splitLine: { lineStyle: { color: p.grid, type: 'dashed' as const } },
  };
  return {
    color: p.series,
    backgroundColor: 'transparent',
    textStyle: { color: p.ink, fontFamily: 'inherit' },
    categoryAxis: { ...axis, splitLine: { show: false } },
    valueAxis: axis,
    timeAxis: { ...axis, splitLine: { show: false } },
    legend: { textStyle: { color: p.muted }, icon: 'roundRect', itemWidth: 10, itemHeight: 10 },
    tooltip: {
      backgroundColor: p.surface,
      borderColor: p.hairline,
      textStyle: { color: p.ink, fontSize: 12 },
      extraCssText: 'border-radius:10px;box-shadow:0 8px 24px rgba(16,24,40,.14);',
    },
  };
}

/** Subscribe to data-theme changes on <html>; returns an unsubscribe function. */
export function observeTheme(onChange: () => void): () => void {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => {};
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => mo.disconnect();
}
