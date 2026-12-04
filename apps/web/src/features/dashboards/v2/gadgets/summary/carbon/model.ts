import type { ResolvedPeriod } from '@qtech-ems/contracts';
import { alignEnergy, dayLabel, sumBuckets, totalOf } from '@/features/dashboards/gadgets/model';
import type { Energy } from '@/shared/api/types';

/** Carbon always reads active energy delivered. */
export const CARBON_TAG = 'e_act_del';

/** tCO2e = kWh x factor (kg per kWh) / 1000. Missing energy stays missing. */
export const toTonnes = (kwh: number | null, factor: number): number | null =>
  kwh === null ? null : (kwh * factor) / 1000;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface CarbonModel {
  tonnes: number | null;
  kwh: number | null;
  /** One row per bucket of the period: label, kWh, tCO2e. */
  rows: Array<{ label: string; kwh: number | null; t: number | null }>;
}

/** Pure: the shared energy buckets of the selected meters, summed (data rules) and multiplied by the factor. */
export function buildCarbon(
  period: Pick<ResolvedPeriod, 'buckets' | 'grain'>,
  deviceIds: string[],
  energy: Energy | undefined,
  factor: number,
): CarbonModel {
  const n = period.buckets.length;
  const kwhByBucket = sumBuckets(
    deviceIds.map((id) => alignEnergy(energy, id, period.buckets)),
    n,
  );
  const kwh = totalOf(kwhByBucket);
  return {
    kwh,
    tonnes: toTonnes(kwh, factor),
    rows: period.buckets.map((ts, i) => ({
      label:
        period.grain === 'month' ? MON[new Date(ts + 5 * 3_600_000).getUTCMonth()]! : dayLabel(ts),
      kwh: kwhByBucket[i] ?? null,
      t: toTonnes(kwhByBucket[i] ?? null, factor),
    })),
  };
}
