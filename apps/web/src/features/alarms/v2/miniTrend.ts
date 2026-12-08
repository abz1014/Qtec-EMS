import { fmtNum } from '@/features/trends/v2/model';
import { fmtDateTime } from './model';
import type { AlarmV2Dto } from './contract';

const HALF_HOUR = 30 * 60_000;
const MINUTE = 60_000;

export interface MiniTrendWindow {
  /** Epoch ms, minute-aligned so the query key is stable while the clock ticks. */
  from: number;
  to: number;
  /** Raise to clear (or to now while active), epoch ms. */
  band: { from: number; to: number };
}

/** Window of the drawer mini trend: 30 min before the raise to 30 min after the clear, never past now. */
export function miniTrendWindow(
  a: Pick<AlarmV2Dto, 'startedAt' | 'clearedAt'>,
  now: number,
): MiniTrendWindow | null {
  const start = Date.parse(a.startedAt);
  if (!Number.isFinite(start)) return null;
  const cleared = a.clearedAt ? Date.parse(a.clearedAt) : NaN;
  const end = Number.isFinite(cleared) ? cleared : now;
  const floor = (v: number) => Math.floor(v / MINUTE) * MINUTE;
  const from = floor(start - HALF_HOUR);
  const to = Math.min(floor(end + HALF_HOUR) + MINUTE, floor(now) + MINUTE);
  if (to <= from) return null;
  return { from, to, band: { from: start, to: Math.max(start, end) } };
}

/** The setpoint to draw, when the alarm has a finite one. */
export const miniTrendMark = (a: Pick<AlarmV2Dto, 'threshold'>): number | null =>
  a.threshold !== null && Number.isFinite(a.threshold) ? +a.threshold.toFixed(6) : null;

/** Screen-reader summary of the chart: what is plotted, over which window, the setpoint, and the range read. */
export function miniTrendSummary(i: {
  title: string;
  unit: string;
  window: MiniTrendWindow;
  mark: number | null;
  active: boolean;
  /** Values of the first plotted series inside the alarm band. */
  inBand: ReadonlyArray<number | null>;
}): string {
  const v = i.inBand.filter((x): x is number => x !== null && Number.isFinite(x));
  const u = i.unit ? ` ${i.unit}` : '';
  const parts = [
    `${i.title}, ${fmtDateTime(i.window.from)} to ${fmtDateTime(i.window.to)}`,
    i.mark === null ? 'no setpoint' : `setpoint ${fmtNum(i.mark, 1)}${u}`,
    `alarm ${i.active ? 'active since' : 'from'} ${fmtDateTime(i.window.band.from)}${
      i.active ? '' : ` to ${fmtDateTime(i.window.band.to)}`
    }`,
  ];
  if (v.length > 0)
    parts.push(
      `during the alarm the reading ranged from ${fmtNum(Math.min(...v), 1)} to ${fmtNum(Math.max(...v), 1)}${u}`,
    );
  return parts.join('; ');
}
