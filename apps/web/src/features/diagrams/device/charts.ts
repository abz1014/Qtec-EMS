import {
  buildLineOption,
  esc,
  formatValue,
  withAlpha,
  type ChartPalette,
  type Limit,
  type Point,
} from '@/design/charts';

type EChartsCoreOption = ReturnType<typeof buildLineOption>;

export interface BulletInput {
  /** One entry per phase; null = no usable reading (no bar, never 0). */
  rows: { label: string; value: number | null }[];
  lo: number;
  hi: number;
  nominal: number;
  unit: string;
  palette: ChartPalette;
  reducedMotion: boolean;
}

/** Phase value against its allowed band: shaded band, dashed limit lines, solid nominal line. */
export function buildBulletOption(i: BulletInput): EChartsCoreOption {
  const { palette: p, lo, hi, nominal, unit } = i;
  const span = hi - lo;
  const vals = i.rows.map((r) => r.value).filter((v): v is number => v !== null);
  const min = Math.min(lo, ...vals) - span * 0.15;
  const max = Math.max(hi, ...vals) + span * 0.15;
  // Labels sit above the plot (line start) so they never collide with the axis tick labels below it;
  // min/max are pushed outward and nominal centred so the three never overlap each other.
  const line = (
    x: number,
    label: string,
    color: string,
    dashed: boolean,
    align: 'left' | 'center' | 'right' = 'center',
  ) => ({
    xAxis: x,
    label: {
      show: true,
      formatter: label,
      color: p.muted,
      fontSize: 11,
      position: 'start' as const,
      align,
      verticalAlign: 'bottom' as const,
      distance: 4,
    },
    lineStyle: { color, type: dashed ? ('dashed' as const) : ('solid' as const), width: 1.5 },
  });
  return {
    animation: !i.reducedMotion,
    textStyle: { color: p.ink },
    grid: { left: 8, right: 24, top: 28, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'item',
      formatter: (a: { name: string; value: number | null }) =>
        `${esc(a.name)}: ${esc(formatValue(a.value, unit))}`,
    },
    xAxis: {
      type: 'value',
      min,
      max,
      axisLabel: { formatter: (v: number) => String(Math.round(v)) },
    },
    yAxis: { type: 'category', inverse: true, data: i.rows.map((r) => r.label) },
    series: [
      {
        type: 'bar',
        barWidth: 14,
        data: i.rows.map((r) => ({
          value: r.value,
          itemStyle: {
            color: r.value !== null && (r.value < lo || r.value > hi) ? p.bad : p.series[0],
            borderRadius: 7,
          },
        })),
        markArea: {
          silent: true,
          itemStyle: { color: withAlpha(p.ok, 0.1) },
          data: [[{ xAxis: lo }, { xAxis: hi }]],
        },
        markLine: {
          silent: true,
          symbol: 'none',
          data: [
            line(lo, `min ${lo.toFixed(0)}`, p.bad, true, 'right'),
            line(nominal, `nominal ${nominal.toFixed(0)}`, p.muted, false),
            line(hi, `max ${hi.toFixed(0)}`, p.bad, true, 'left'),
          ],
        },
      },
    ],
  };
}

export interface TrendInput {
  name: string;
  points: Point[];
  unit: string;
  limits: Limit[];
  palette: ChartPalette;
  reducedMotion: boolean;
  /** Clamp the axis (e.g. PF to 1). */
  maxCap?: number;
  minFloor?: number;
}

/** Line trend in site time with an auto-scaled axis that always contains the limit lines. */
export function buildDeviceTrendOption(i: TrendInput): EChartsCoreOption {
  const vals = i.points.map((p) => p[1]).filter((v): v is number => v !== null);
  const all = [...vals, ...i.limits.map((l) => l.value)];
  let lo = all.length ? Math.min(...all) : 0;
  let hi = all.length ? Math.max(...all) : 1;
  if (hi === lo) {
    hi += 1;
    lo -= 1;
  }
  const pad = (hi - lo) * 0.08;
  const opt = buildLineOption({
    series: [{ name: i.name, points: i.points, area: true }],
    palette: i.palette,
    reducedMotion: i.reducedMotion,
    unit: i.unit,
    limits: i.limits,
  }) as Record<string, unknown>;
  const min = i.minFloor !== undefined ? Math.max(i.minFloor, lo - pad) : lo - pad;
  const max = i.maxCap !== undefined ? Math.min(i.maxCap, hi + pad) : hi + pad;
  return {
    ...opt,
    useUTC: true,
    yAxis: {
      type: 'value',
      min,
      max,
      axisLabel: { formatter: (v: number) => String(+v.toFixed(2)) },
    },
  };
}
