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
import type { GadgetContext } from '@/features/dashboards/gadgets/types';
import type { V2GadgetProps } from '../../registry';
import {
  EnState,
  axisLabel,
  csvLabel,
  roundOrBlank,
  usePublishCsv,
  useResolvedPeriod,
} from '../shared';
import { pfSeries } from './model';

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

  const model = useMemo(() => {
    if (!kwhQ.data || !kvarhQ.data) return null;
    const n = period.buckets.length;
    const kwh = sumBuckets(
      ids.map((id) => alignEnergy(kwhQ.data, id, period.buckets)),
      n,
    );
    const kvarh = sumBuckets(
      ids.map((id) => alignEnergy(kvarhQ.data, id, period.buckets)),
      n,
    );
    return { kwh, kvarh, pf: pfSeries(kwh, kvarh) };
  }, [kwhQ.data, kvarhQ.data, ids, period.buckets]);

  usePublishCsv(
    doc.id,
    preset,
    model
      ? {
          headers: ['Day', 'kWh', 'kvarh', 'Power factor'],
          rows: period.buckets.map((t, i) => [
            csvLabel(t, period.grain),
            roundOrBlank(model.kwh[i]),
            roundOrBlank(model.kvarh[i]),
            model.pf[i] ?? '',
          ]),
          filename: 'energy-power-factor',
        }
      : null,
  );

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
          unit: '',
        }}
      />
    </div>
  );
}
