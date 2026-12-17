import type { TrendDoc } from '@qtech-ems/contracts';
import type { TrendPeriodId } from '../v2/model';
import { explorerToDoc } from './entities';
import type { AxisPlan, EntityIn } from './model';

/** The stored doc of the plotted rows: one series per meter and parameter, the second unit on the right axis. */
export function entitiesToDoc(
  rows: ReadonlyArray<{ entity: EntityIn; tag: string; unit: string }>,
  axes: Extract<AxisPlan, { kind: 'axes' }>,
  range: TrendPeriodId,
  win: { from: number; to: number } | null,
): TrendDoc | null {
  return explorerToDoc({
    series: rows.map((r) => ({ kind: r.entity.kind, id: r.entity.id, tag: r.tag, unit: r.unit })),
    range,
    win,
    axisUnits: axes.units,
    axisOf: axes.axisOf,
  });
}
