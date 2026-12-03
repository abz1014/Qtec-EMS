import { useMemo, useState } from 'react';
import { EmptyState, Panel, Segmented, Skeleton } from '@/design';
import { EChart, buildBarOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { useEnergy } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import {
  buildEnergyModel,
  defaultGrain,
  presetRange,
  toSiteIso,
  type PresetKey,
} from '@/features/energy/model';
import { Kpi, Val } from './Kpi';
import { counterToK, usable, type Readings } from './readings';

const PERIODS: { value: Exclude<PresetKey, 'custom' | '30d'>; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7d', label: 'Last 7 days' },
  { value: 'month', label: 'This month' },
];

const COUNTERS = [
  ['e_act_del', 'Active, delivered', 'kWh'],
  ['e_act_rec', 'Active, received', 'kWh'],
  ['e_react_del', 'Reactive, delivered', 'kVARh'],
  ['e_react_rec', 'Reactive, received', 'kVARh'],
] as const;

const DEMAND = [
  ['p_dmd_present', 'Demand now'],
  ['p_dmd_peak', 'Peak demand (meter register)'],
] as const;

export function EnergyTab({
  id,
  name,
  readings: r,
  offline,
}: {
  id: string;
  name: string;
  readings: Readings;
  offline: boolean;
}) {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const [period, setPeriod] = useState<(typeof PERIODS)[number]['value']>('today');
  const range = useMemo(() => presetRange(period, Date.now()), [period]);
  const grain = defaultGrain(period);
  const q = useEnergy(
    {
      deviceIds: [id],
      tagKey: 'e_act_del',
      from: toSiteIso(range.from),
      to: toSiteIso(range.to),
      grain,
    },
    { refetchMs: period === 'yesterday' ? false : 60_000 },
  );
  const model = useMemo(
    () => buildEnergyModel(q.data, [{ id, name }], { range, grain, metric: 'e_act_del' }),
    [q.data, id, name, range, grain],
  );
  const now = Date.now();
  const hasData = model.rows.some((x) => x.total !== null);
  const inProgress = model.rows.findIndex((x, i) => {
    const next = model.rows[i + 1]?.ts ?? Infinity;
    return x.ts <= now && now < next && now < range.to;
  });
  const option = useMemo(
    () =>
      buildBarOption({
        categories: model.rows.map((x) => x.label),
        series: [{ name: 'Active energy', values: model.rows.map((x) => x.total) }],
        palette,
        reducedMotion: reduced,
        unit: 'kWh',
        inProgressIndex: inProgress >= 0 ? inProgress : undefined,
      }),
    [model, palette, reduced, inProgress],
  );
  const label = PERIODS.find((p) => p.value === period)!.label;

  return (
    <div className="mt-3 space-y-4">
      <Panel
        title="Energy used"
        aria-label="Energy used"
        actions={
          <Segmented aria-label="Period" value={period} onChange={setPeriod} options={PERIODS} />
        }
      >
        <p className="mb-3 text-xs text-[var(--muted)]">
          Active energy delivered, {label.toLowerCase()} · Asia/Karachi
          {inProgress >= 0 ? ' · hatched bar is still accumulating' : ''}
        </p>
        {q.isPending ? (
          <Skeleton height={220} />
        ) : q.isError ? (
          <EmptyState title="Can't load energy" description={`${q.error.message}.`} />
        ) : !hasData ? (
          <EmptyState
            title="No energy readings in this period"
            description="The meter reported no usable energy counter values."
          />
        ) : (
          <div className="grid gap-4 lg:grid-cols-[1fr_3fr]">
            <div className="space-y-3">
              <Kpi
                label={`Energy ${label.toLowerCase()}`}
                value={model.total}
                quality={model.total === null ? 2 : 0}
                digits={0}
                unit="kWh"
                offline={false}
                reference={
                  model.partialBuckets > 0
                    ? `${model.partialBuckets} ${model.partialBuckets === 1 ? 'interval' : 'intervals'} incomplete`
                    : 'All intervals complete'
                }
              />
              {model.peak && (
                <p className="text-sm text-[var(--muted)]">
                  Highest {grain} kWh: {model.peak.label},{' '}
                  <span className="tabular-nums">{fmtNumber(model.peak.value, 0)} kWh</span>
                </p>
              )}
            </div>
            <div role="img" aria-label={`Active energy per ${grain}, ${label.toLowerCase()}`}>
              <EChart option={option} height={240} />
            </div>
          </div>
        )}
      </Panel>

      <Panel title="Energy counters" aria-label="Energy counters">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {COUNTERS.map(([key, text, unit]) => (
            <Kpi
              key={key}
              label={text}
              value={counterToK(r[key])}
              quality={r[key]?.quality ?? 2}
              digits={0}
              unit={unit}
              offline={offline}
              reference="Lifetime total"
            />
          ))}
        </div>
      </Panel>

      <Panel title="Demand" aria-label="Demand">
        <div className="grid grid-cols-2 gap-3">
          {DEMAND.map(([key, text]) => {
            const reading = r[key];
            const measured = reading !== undefined && reading.quality !== 4;
            return measured ? (
              <Kpi
                key={key}
                label={text}
                value={usable(reading)}
                quality={reading.quality}
                digits={1}
                unit="kW"
                offline={offline}
                reference="Average over the meter's demand window"
              />
            ) : (
              <div key={key} className="rounded-xl border border-[var(--hairline)] p-3">
                <div className="text-xs text-[var(--muted)]">{text}</div>
                <div className="mt-1 text-sm">
                  <Val value={null} quality={4} />
                </div>
              </div>
            );
          })}
        </div>
      </Panel>
    </div>
  );
}
