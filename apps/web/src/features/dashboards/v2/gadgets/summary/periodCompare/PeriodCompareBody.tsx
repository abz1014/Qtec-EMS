import { useMemo } from 'react';
import { toSiteIso, unallocatedNote } from '@qtech-ems/contracts';
import { PresetChart } from '@/design/charts/presets';
import {
  NO_SOURCES,
  lifecycle,
  useGadgetEnergy,
  useSourceDevices,
} from '@/features/dashboards/gadgets/data';
import type { GadgetContext } from '@/features/dashboards/gadgets/types';
import type { V2GadgetProps } from '../../registry';
import { SumState, usePublishCsv, useResolvedPeriod } from '../shared';
import { QUANTITY_TAG, buildCompare, quantityOf } from './model';
import '../summary.css';

/** Energy per bucket against the previous period (kWh, or kvarh with `options.quantity`). */
export function PeriodCompareBody({ doc, period: preset, sources }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'this_week_over_last');
  const quantity = quantityOf(doc.options);
  const tag = QUANTITY_TAG[quantity];
  const { query: devicesQ, devices } = useSourceDevices({
    deviceIds: sources.deviceIds,
  } as GadgetContext);
  const ids = useMemo(() => devices.map((d) => d.id), [devices]);
  const cur = useGadgetEnergy(
    ids,
    tag,
    { from: toSiteIso(period.current.from), to: toSiteIso(period.current.to) },
    period.grain,
  );
  const prev = useGadgetEnergy(
    ids,
    tag,
    period.previous
      ? { from: toSiteIso(period.previous.from), to: toSiteIso(period.previous.to) }
      : null,
    period.grain,
  );
  const hasPrev = period.previous !== null;
  const model = useMemo(
    () => (cur.data ? buildCompare(period, tag, quantity, ids, cur.data, prev.data) : null),
    [period, tag, quantity, ids, cur.data, prev.data],
  );
  const unit = quantity === 'kvarh' ? 'kvarh' : 'kWh';
  usePublishCsv(
    doc.id,
    preset,
    model
      ? {
          headers: model.previous
            ? ['Period', `${model.previousLabel} (${unit})`, `${model.currentLabel} (${unit})`]
            : ['Period', unit],
          rows: model.csvLabels.map((l, i) => [
            l,
            ...(model.previous ? [roundOrNull(model.previous[i] ?? null)] : []),
            roundOrNull(model.current[i] ?? null),
          ]),
          filename: quantity === 'kvarh' ? 'reactive-energy' : 'energy-usage',
        }
      : null,
  );

  const chartData = useMemo(() => {
    if (!model) return null;
    const series =
      model.previous && model.previousLabel
        ? [
            { name: model.previousLabel, data: model.previous },
            { name: model.currentLabel, data: model.current },
          ]
        : [{ name: model.currentLabel, data: model.current }];
    return { categories: model.categories, series, yName: unit, unit };
  }, [model, unit]);

  const state = lifecycle([devicesQ, ...(ids.length ? [cur, ...(hasPrev ? [prev] : [])] : [])]);
  if (state?.state === 'loading') return <SumState kind="loading" />;
  if (state?.state === 'error')
    return (
      <SumState
        kind="error"
        message={state.message}
        {...(state.retry ? { onRetry: state.retry } : {})}
      />
    );
  if (ids.length === 0) return <SumState kind="empty" message={NO_SOURCES} />;
  // Early on a Monday the new week has no readings yet; the previous week still has something to show.
  if (
    !model ||
    !chartData ||
    (model.current.every((v) => v === null) && (model.previous ?? []).every((v) => v === null))
  )
    return <SumState kind="empty" message="No energy readings in this period." />;
  return (
    <div className="chart" data-fidelity="chart">
      <PresetChart
        preset="groupedBar"
        height="100%"
        ariaLabel={`${doc.title}: ${model.currentLabel}${model.previousLabel ? ` against ${model.previousLabel}` : ''}`}
        data={chartData}
      />
      {model.unallocated !== undefined && (
        <div className="sum-kpi-note">{unallocatedNote(model.unallocated, model.unit)}</div>
      )}
    </div>
  );
}

const roundOrNull = (v: number | null) => (v === null ? null : Math.round(v));
