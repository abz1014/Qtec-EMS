import { thdCurrent, thdVoltage } from '@qtech-ems/contracts';

/** Pure maths of the device page (mockup `js/views/device.js`), kept apart from React so it is unit tested. */

const avg = (a: readonly number[]) => a.reduce((s, v) => s + v, 0) / a.length;

/** Line-to-line voltage of two phase voltages 120 degrees apart. */
export function lineToLine(a: number, b: number): number {
  return Math.sqrt(a * a + b * b + a * b);
}

/** Largest deviation from the mean as a percent of the mean (NEMA style); null with fewer than two values. */
export function unbalancePct(values: readonly (number | null)[]): number | null {
  const good = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (good.length < 2) return null;
  const m = avg(good);
  if (m === 0) return null;
  return (100 * Math.max(...good.map((v) => Math.abs(v - m)))) / Math.abs(m);
}

/** Neutral current derived from the three phase currents (120 degree phasors). */
export function neutralCurrent(i: readonly [number, number, number]): number {
  const [a, b, c] = i;
  return Math.sqrt(Math.max(0, a * a + b * b + c * c - a * b - b * c - c * a));
}

/** % load of one phase: current over the rated current; null until a positive rated current is set. */
export function percentLoad(
  currentA: number | null,
  ratedA: number | null | undefined,
): number | null {
  if (currentA === null || !Number.isFinite(currentA)) return null;
  if (ratedA === null || ratedA === undefined || !(ratedA > 0)) return null;
  return (100 * currentA) / ratedA;
}

export interface NetEnergy {
  /** kWh delivered minus kWh received; delivered only when the meter has no export counter. */
  kwh: number | null;
  /** True when the export (received) counter is missing, so the figure is import only. */
  incomplete: boolean;
}

/** Net active energy `e_act_del - e_act_rec` (both in kWh). Missing delivered = no figure. */
export function netEnergy(delivered: number | null, received: number | null): NetEnergy {
  if (delivered === null) return { kwh: null, incomplete: true };
  if (received === null) return { kwh: delivered, incomplete: true };
  return { kwh: delivered - received, incomplete: false };
}

/** Which THD tag keys to chart for a meter, from the keys it reports (empty = THD not measured). */
export function thdTrendKeys(reported: readonly string[]): {
  voltage: string | null;
  current: string | null;
} {
  const has = (k: string) => reported.includes(k);
  const voltage = ['thd_v_ln', 'thd_v_an', 'thd_v_ll', 'thd_v_ab'].find(has) ?? null;
  const current = ['thd_i_a'].find(has) ?? null;
  return { voltage, current };
}

/** Latest THD (voltage, current) from tag values; null when the meter does not report it. */
export function thdFromValues(values: Record<string, number | null>): {
  v: number | null;
  i: number | null;
} {
  return { v: thdVoltage(values), i: thdCurrent(values) };
}
