/** Shared axis helpers: "nice" rounded value ticks and tick labels without float noise. */

export interface NiceAxis {
  min: number;
  max: number;
  interval: number;
}

const STEPS = [1, 2, 2.5, 5, 10];

/** Round to the precision of the step so 0.1 + 0.2 style noise never reaches a label. */
function clean(v: number, step: number): number {
  const digits = Math.max(0, 1 - Math.floor(Math.log10(step)));
  return Number(v.toFixed(Math.min(digits + 1, 10)));
}

/**
 * Rounded axis bounds and step (1, 2, 2.5, 5 x 10^n) around [lo, hi] with about `target` intervals.
 * `includeZero` keeps the baseline at zero (power, energy); otherwise the axis fits the data.
 */
export function niceAxis(
  lo: number,
  hi: number,
  opts: { target?: number; includeZero?: boolean; min?: number; max?: number } = {},
): NiceAxis {
  const target = opts.target ?? 5;
  let a = Number.isFinite(lo) ? lo : 0;
  let b = Number.isFinite(hi) ? hi : 1;
  if (opts.includeZero) {
    a = Math.min(a, 0);
    b = Math.max(b, 0);
  }
  if (b - a < 1e-9) {
    const pad = Math.abs(a) > 1e-9 ? Math.abs(a) * 0.05 : 1;
    a -= pad;
    b += pad;
  }
  const raw = (b - a) / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = (STEPS.map((m) => m * mag).find((s) => s >= raw - 1e-12) ?? 10 * mag) as number;
  let min = clean(Math.floor(a / step + 1e-9) * step, step);
  let max = clean(Math.ceil(b / step - 1e-9) * step, step);
  if (opts.min !== undefined && min < opts.min) min = opts.min;
  if (opts.max !== undefined && max > opts.max) max = opts.max;
  return { min, max, interval: clean(step, step) };
}

/** Tick label for a value axis: just enough decimals for the step, thousands separated. */
export function formatTick(v: number, interval = 1): string {
  const digits = Math.min(4, (String(Number(interval.toFixed(6))).split('.')[1] ?? '').length);
  const r = Number(v.toFixed(digits));
  return (Object.is(r, -0) ? 0 : r).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** ECharts yAxis config with nice ticks. */
export function valueAxis(ax: NiceAxis) {
  return {
    type: 'value' as const,
    min: ax.min,
    max: ax.max,
    interval: ax.interval,
    axisLabel: { formatter: (v: number) => formatTick(v, ax.interval) },
  };
}
