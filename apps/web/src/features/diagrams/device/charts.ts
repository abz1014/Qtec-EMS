import {
  buildLineOption,
  niceAxis,
  valueAxis,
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
    xAxis: { ...valueAxis(niceAxis(min, max)), type: 'value' as const },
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
  /** Visible window; the axis ends at `to` (now), so nothing is drawn or implied beyond the latest data. */
  xRange?: { from: number; to: number };
}

/** Line trend in site time with a rounded auto-scaled axis that always contains the limit lines. */
export function buildDeviceTrendOption(i: TrendInput): EChartsCoreOption {
  return buildLineOption({
    series: [{ name: i.name, points: i.points, area: true }],
    palette: i.palette,
    reducedMotion: i.reducedMotion,
    unit: i.unit,
    limits: i.limits,
    xRange: i.xRange,
    // power starts at zero; voltage, frequency and PF fit the data so small swings stay visible
    includeZero: i.minFloor === 0,
    yMin: i.minFloor,
    yMax: i.maxCap,
  });
}
