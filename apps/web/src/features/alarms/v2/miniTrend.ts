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

/** How the alarm's limit relates to a chart: a level on its own tag, a % of the contract MDI, or not a level. */
export type SetpointRule = 'level' | 'mdi' | 'none';

/**
 * Rule types whose limit is a level of the alarm's own tag (same unit as the reading). Everything else is not a
 * level on a trend: stale is `maxAgeS`, comm_loss has no limit, data_health is `minPct`, counter_reset has none,
 * rate_of_change is a delta. demand_mdi is a % of the contract MDI (kW on the demand trend).
 */
export function setpointRule(a: Pick<AlarmV2Dto, 'ruleType' | 'kind'>): SetpointRule {
  switch (a.ruleType || a.kind) {
    case 'threshold':
    case 'voltage_ln':
    case 'frequency':
    case 'power_factor':
    case 'pf_min':
    case 'derived_threshold':
      return 'level';
    case 'demand_mdi':
      return 'mdi';
    default:
      return 'none';
  }
}

/** True when the alarm can be plotted on its own meter and tag. */
export const hasOwnSeries = (a: Pick<AlarmV2Dto, 'deviceId' | 'tagKey' | 'ruleType' | 'kind'>) =>
  Boolean(a.deviceId && a.tagKey) && setpointRule(a) === 'level';

const sameUnit = (x: string | null | undefined, y: string | null | undefined) =>
  (x ?? '').trim() === (y ?? '').trim();

/**
 * The setpoint to draw, or null. A level is drawn only on the alarm's own tag, in the same unit. The demand
 * limit (a % of the contract MDI) becomes kW with the MDI, or is omitted without it. All other rules draw none.
 */
export function miniTrendMark(
  a: Pick<AlarmV2Dto, 'threshold' | 'unit' | 'ruleType' | 'kind'>,
  plotted: { own: boolean; unit: string | null },
  mdiKw: number | null,
): number | null {
  if (a.threshold === null || !Number.isFinite(a.threshold)) return null;
  const round = (v: number) => +v.toFixed(6);
  switch (setpointRule(a)) {
    case 'level':
      return plotted.own && sameUnit(a.unit, plotted.unit) ? round(a.threshold) : null;
    case 'mdi':
      if (sameUnit(a.unit, '%'))
        return mdiKw !== null && mdiKw > 0 ? round((a.threshold / 100) * mdiKw) : null;
      return sameUnit(a.unit, plotted.unit) ? round(a.threshold) : null;
    default:
      return null;
  }
}

/** Screen-reader summary of the chart: what is plotted, over which window, the setpoint, and the range read. */
export function miniTrendSummary(i: {
  title: string;
  unit: string;
  window: MiniTrendWindow;
  mark: number | null;
  active: boolean;
  /** Values of every plotted data series inside the alarm band. */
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
