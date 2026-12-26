import { useMemo } from 'react';
import { toSiteIso } from '@qtech-ems/contracts';
import { PresetChart, readPresetColors } from '@/design/charts/presets';
import {
  NO_SOURCES,
  lifecycle,
  useGadgetEnergy,
  useSourceDevices,
} from '@/features/dashboards/gadgets/data';
import { alignEnergy, sumBuckets } from '@/features/dashboards/gadgets/model';
import { fullKvarh, leftOutNotes, pfSums } from '@/features/dashboards/gadgets/pfPlaces';
import type { GadgetContext } from '@/features/dashboards/gadgets/types';
import type { V2GadgetProps } from '../../registry';
import {
  EnState,
  axisLabel,
  csvLabel,
  roundOrNull,
  usePublishCsv,
  useResolvedPeriod,
} from '../shared';
import { pfSeries, sameMeasured } from './model';

/** Daily active energy bars with the power factor line, PF from kWh and kvarh (mockup `lineOverlayBar`). */
export function EnergyPfBody({ doc, period: preset, sources }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const { query: devicesQ, devices } = useSourceDevices({
    deviceIds: sources.deviceIds,
  } as GadgetContext);
  const ids = useMemo(() => devices.map((d) => d.id), [devices]);
  const range = { from: toSiteIso(period.current.from), to: toSiteIso(period.current.to) };
  const kwhQ = useGadgetEnergy(ids, 'e_act_del', range, period.grain);
  const kvarhQ = useGadgetEnergy(ids, 'e_react_del', range, period.grain);

  const upTo = period.inProgressIndex >= 0 ? period.inProgressIndex + 1 : period.buckets.length;

  const model = useMemo(() => {
    if (!kwhQ.data || !kvarhQ.data) return null;
    const n = period.buckets.length;
    const kwhDev = ids.map((id) => alignEnergy(kwhQ.data, id, period.buckets));
    const kvarhDev = ids.map((id) => alignEnergy(kvarhQ.data, id, period.buckets));
    const kwh = sumBuckets(kwhDev, n);
    const kvarh = fullKvarh(ids, kvarhQ.data, period.buckets);
    const same = sameMeasured(kwhDev, kvarhDev);
    const used = pfSums(ids, kwhQ.data, kvarhQ.data, period.buckets, upTo);
    const pf = kwh.map(() => null) as Array<number | null>;
    if (same) pfSeries(used.kwh, used.kvarh).forEach((v, i) => (pf[i] = v));
    const names = new Map(devices.map((d) => [d.id, d.name]));
    const notes = leftOutNotes(
      used.leftOut,
      upTo,
      (id) => names.get(id) ?? id,
      ids.length > 1 && pf.some((v) => v !== null),
      {
        tail: 'The power factor covers only the used part.',
      },
    );
    return { kwh, kvarh, same, pf, used, notes };
  }, [kwhQ.data, kvarhQ.data, ids, devices, period.buckets, upTo]);

  const csv = useMemo(
    () =>
      model
        ? {
            headers: [
              period.grain === 'month' ? 'Month' : period.grain === 'hour' ? 'Hour' : 'Day',
              'kWh',
              'kvarh',
              'Power factor',
              ...(model.notes.length
                ? ['kWh used for power factor', 'kvarh used for power factor']
                : []),
            ],
            rows: period.buckets.map((t, i) => [
              csvLabel(t, period.grain),
              roundOrNull(model.kwh[i]),
              roundOrNull(model.kvarh[i]),
              model.pf[i] ?? null,
              ...(model.notes.length
                ? [roundOrNull(model.used.kwh[i]), roundOrNull(model.used.kvarh[i])]
                : []),
            ]),
            filename: 'energy-power-factor',
          }
        : null,
    [model, period],
  );
  usePublishCsv(doc.id, preset, csv);

  const state = lifecycle([devicesQ, ...(ids.length ? [kwhQ, kvarhQ] : [])]);
  if (state?.state === 'loading') return <EnState kind="loading" />;
  if (state?.state === 'error')
    return (
      <EnState
        kind="error"
        message={state.message}
        {...(state.retry ? { onRetry: state.retry } : {})}
      />
    );
  if (ids.length === 0) return <EnState kind="empty" message={NO_SOURCES} />;
  if (!model || model.kwh.every((v) => v === null))
    return <EnState kind="empty" message="No energy readings in this period." />;

  const C = readPresetColors();
  const span = period.current.to - period.current.from;
  return (
    <>
      {!model.same && (
        <p className="en-note en-warn" data-testid="pf-mismatch">
          Power factor needs kWh and kvarh from the same meters.
        </p>
      )}
      {model.notes.map((n) => (
        <p key={n} className="en-note en-warn">
          {n}
        </p>
      ))}
      <div className="chart" data-fidelity="chart">
        <PresetChart
          preset="lineOverlayBar"
          height="100%"
          ariaLabel={`${doc.title}: active energy per ${period.grain} with power factor`}
          data={{
            categories: period.buckets.map((t) => axisLabel(t, period.grain, span)),
            bars: [
              {
                name: 'Active energy (kWh)',
                data: model.kwh.map((v) => (v === null ? null : Math.round(v))),
                color: C.brand,
              },
            ],
            lines: [{ name: 'Power factor', data: model.pf, color: C.series[1]! }],
            yName: 'kWh',
            y2Name: 'Power factor',
            y2Axis: { min: 0.7, max: 1, interval: 0.05 },
            unit: '',
          }}
        />
      </div>
    </>
  );
}
