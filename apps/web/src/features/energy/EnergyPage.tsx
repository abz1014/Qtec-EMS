import { useMemo, useState } from 'react';
import { AlertTriangle, Download } from 'lucide-react';
import { useTheme } from '@/app/theme';
import { useDevices, useEnergy } from '@/shared/api/queries';
import type { EnergyGrain } from '@/shared/api/types';
import { fmtNumber, fmtPercent } from '@/shared/lib/format';
import { Card, MetricTile } from '@/shared/ui';
import { EnergyChart, EnergyDonut } from './EnergyChart';
import { meterColor } from './colors';
import {
  METRICS,
  PRESETS,
  buildEnergyModel,
  customRange,
  defaultGrain,
  energyCsv,
  fmtEnergy,
  hourGrainAllowed,
  metricInfo,
  presetRange,
  toDateInput,
  toSiteIso,
  type MetricKey,
  type PresetKey,
  type Range,
} from './model';

const GRAINS: { key: EnergyGrain; label: string }[] = [
  { key: 'hour', label: 'Hour' },
  { key: 'day', label: 'Day' },
  { key: 'month', label: 'Month' },
];

const seg = (on: boolean) =>
  `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-live ${
    on ? 'bg-power/15 text-power' : 'text-dim hover:bg-raised/70 hover:text-ink'
  }`;

function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function EnergyPage() {
  const { theme } = useTheme();
  const devices = useDevices();
  const [preset, setPreset] = useState<PresetKey>('today');
  const [grain, setGrain] = useState<EnergyGrain>('hour');
  const [metric, setMetric] = useState<MetricKey>('e_act_del');
  const [excluded, setExcluded] = useState<string[]>([]);
  const [customFrom, setCustomFrom] = useState(() => toDateInput(Date.now() - 6 * 86_400_000));
  const [customTo, setCustomTo] = useState(() => toDateInput(Date.now()));

  const meters = useMemo(
    () => (devices.data ?? []).filter((d) => d.enabled).map((d) => ({ id: d.id, name: d.name })),
    [devices.data],
  );
  const selected = useMemo(
    () => meters.filter((m) => !excluded.includes(m.id)),
    [meters, excluded],
  );

  // A fresh `now` per preset/render-minute is enough; the range only moves at midnight.
  const range: Range | null = useMemo(
    () =>
      preset === 'custom' ? customRange(customFrom, customTo) : presetRange(preset, Date.now()),
    [preset, customFrom, customTo],
  );
  const hourOk = range ? hourGrainAllowed(range) : true;
  const effGrain: EnergyGrain = grain === 'hour' && !hourOk ? 'day' : grain;
  const info = metricInfo(metric);

  const energy = useEnergy(
    {
      deviceIds: selected.map((m) => m.id),
      tagKey: metric,
      from: range ? toSiteIso(range.from) : '',
      to: range ? toSiteIso(range.to) : '',
      grain: effGrain,
    },
    { refetchMs: preset === 'custom' || preset === 'yesterday' ? false : 60_000 },
  );

  const model = useMemo(
    () =>
      range ? buildEnergyModel(energy.data, selected, { range, grain: effGrain, metric }) : null,
    [energy.data, selected, range, effGrain, metric],
  );

  const pickPreset = (k: PresetKey) => {
    setPreset(k);
    if (k !== 'custom') setGrain(defaultGrain(k));
  };
  const toggleMeter = (id: string) =>
    setExcluded((ex) => {
      if (ex.includes(id)) return ex.filter((x) => x !== id);
      return meters.length - ex.length <= 1 ? ex : [...ex, id]; // keep at least one meter
    });

  const colorIndex = (id: string) => selected.findIndex((m) => m.id === id);
  const total = fmtEnergy(model?.total ?? null, info.unit);
  const hasData = !!model && model.rows.length > 0;
  const topMeter = model?.meters.reduce<(typeof model.meters)[number] | null>(
    (a, m) => (m.total !== null && (!a || m.total > (a.total ?? -1)) ? m : a),
    null,
  );

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">Energy</h1>
          <p className="mt-1 text-sm text-dim">
            Consumption per meter. All times are Asia/Karachi.
          </p>
        </div>
        <button
          type="button"
          disabled={!hasData}
          onClick={() =>
            model &&
            downloadCsv(
              `energy_${metric}_${effGrain}_${toDateInput(range!.from)}_${toDateInput(range!.to - 1)}.csv`,
              energyCsv(model, selected, info.unit),
            )
          }
          className="inline-flex items-center gap-2 rounded-xl border border-line/50 bg-surface/60 px-3.5 py-2 text-sm font-medium text-ink transition-colors hover:border-power/60 hover:text-power focus-visible:outline focus-visible:outline-2 focus-visible:outline-live disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Download size={16} aria-hidden="true" />
          Export CSV
        </button>
      </header>

      {/* Controls */}
      <Card className="space-y-4 p-4" aria-label="Energy controls">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div role="group" aria-label="Range" className="flex flex-wrap gap-1">
            {PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                aria-pressed={preset === p.key}
                onClick={() => pickPreset(p.key)}
                className={seg(preset === p.key)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Grain" className="flex gap-1 rounded-xl bg-bg/40 p-1">
            {GRAINS.map((g) => {
              const off = g.key === 'hour' && !hourOk;
              return (
                <button
                  key={g.key}
                  type="button"
                  aria-pressed={effGrain === g.key}
                  disabled={off}
                  title={off ? 'Hourly data is limited to 62 days' : undefined}
                  onClick={() => setGrain(g.key)}
                  className={`${seg(effGrain === g.key)} disabled:cursor-not-allowed disabled:opacity-40`}
                >
                  {g.label}
                </button>
              );
            })}
          </div>
          <label className="flex items-center gap-2 text-sm text-dim">
            Metric
            <select
              value={metric}
              onChange={(e) => setMetric(e.target.value as MetricKey)}
              className="rounded-lg border border-line/50 bg-surface px-2.5 py-1.5 text-sm text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-live"
            >
              {METRICS.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label} ({m.unit})
                </option>
              ))}
            </select>
          </label>
        </div>

        {preset === 'custom' && (
          <div className="flex flex-wrap items-center gap-3 text-sm text-dim">
            <label className="flex items-center gap-2">
              From
              <input
                type="date"
                value={customFrom}
                max={customTo}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded-lg border border-line/50 bg-surface px-2.5 py-1.5 text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-live"
              />
            </label>
            <label className="flex items-center gap-2">
              To
              <input
                type="date"
                value={customTo}
                min={customFrom}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded-lg border border-line/50 bg-surface px-2.5 py-1.5 text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-live"
              />
            </label>
            {!range && (
              <span role="alert" className="text-bad">
                Pick an end date on or after the start date.
              </span>
            )}
          </div>
        )}

        <div role="group" aria-label="Meters" className="flex flex-wrap items-center gap-2">
          <span className="label mr-1">Meters</span>
          {meters.map((m) => {
            const on = !excluded.includes(m.id);
            const ci = colorIndex(m.id);
            return (
              <button
                key={m.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggleMeter(m.id)}
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-live ${
                  on
                    ? 'border-line/70 bg-raised/70 text-ink'
                    : 'border-line/30 text-faint hover:text-dim'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 rounded-sm"
                  style={{
                    background: on && ci >= 0 ? meterColor(ci) : 'transparent',
                    boxShadow: on ? undefined : 'inset 0 0 0 1px currentColor',
                  }}
                />
                {m.name}
              </button>
            );
          })}
          {devices.isPending && <span className="text-sm text-faint">Loading meters…</span>}
        </div>
      </Card>

      {devices.isError ? (
        <Card className="p-6" role="alert">
          <h2 className="font-display text-lg font-semibold">Can't load the meter list</h2>
          <p className="mt-1 text-sm text-dim">{devices.error.message}</p>
        </Card>
      ) : energy.isError && !energy.data ? (
        <Card className="p-6" role="alert">
          <h2 className="font-display text-lg font-semibold">Can't load energy data</h2>
          <p className="mt-1 text-sm text-dim">
            {energy.error.message}.{' '}
            <button
              type="button"
              className="text-live underline"
              onClick={() => void energy.refetch()}
            >
              Try again
            </button>
          </p>
        </Card>
      ) : !model || (energy.isPending && selected.length > 0) ? (
        <p role="status" className="p-8 text-dim">
          Loading energy…
        </p>
      ) : !hasData ? (
        <Card className="p-10 text-center">
          <h2 className="font-display text-lg font-semibold">No energy recorded in this range</h2>
          <p className="mt-1 text-sm text-dim">
            Pick a wider range or another metric. Periods without readings are left empty, never
            shown as 0.
          </p>
        </Card>
      ) : (
        <>
          {/* KPI strip */}
          <Card
            className="grid grid-cols-2 gap-x-6 gap-y-5 p-5 lg:grid-cols-4"
            aria-label="Key figures"
          >
            <div>
              <MetricTile
                label="Total in range"
                size="lg"
                value={model.total}
                format={(v) => fmtEnergy(v, info.unit)}
                unavailableReason={model.total === null ? 'No data in range' : undefined}
              />
              {model.partialBuckets > 0 && (
                <div className="mt-1 text-[11px] text-faint">
                  Includes {model.partialBuckets} partial{' '}
                  {model.partialBuckets === 1 ? 'bucket' : 'buckets'}
                </div>
              )}
            </div>
            <div className="min-w-0">
              <div className="label">Peak {effGrain}</div>
              <div className="mt-0.5 flex items-baseline gap-1 whitespace-nowrap">
                <span className="num text-3xl font-semibold">
                  {fmtEnergy(model.peak?.value ?? null, info.unit).text}
                </span>
                <span className="text-xs font-medium text-dim">
                  {fmtEnergy(model.peak?.value ?? null, info.unit).unit}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-faint">{model.peak?.label ?? 'No data'}</div>
            </div>
            <MetricTile
              label="Average per day"
              size="md"
              value={model.avgPerDay}
              format={(v) => fmtEnergy(v, info.unit)}
              unavailableReason={model.avgPerDay === null ? 'No data in range' : undefined}
            />
            <div className="min-w-0">
              <div className="label">Largest share</div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <span className="num text-3xl font-semibold">
                  {fmtPercent(topMeter?.share ?? null, 0)}
                </span>
              </div>
              <div className="mt-1 truncate text-[11px] text-faint">
                {topMeter?.name ?? 'No data'}
              </div>
            </div>
          </Card>

          {/* Chart */}
          <Card className="p-5" aria-label="Energy over time">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-lg font-semibold">
                {info.label} per {effGrain}
              </h2>
              <ul
                className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-dim"
                aria-label="Legend"
              >
                {selected.map((m, i) => (
                  <li key={m.id} className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 rounded-sm"
                      style={{ background: meterColor(i) }}
                    />
                    {m.name}
                  </li>
                ))}
                <li className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-4 rounded-sm border border-dashed border-dim"
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(135deg, currentColor 0 2px, transparent 2px 5px)',
                    }}
                  />
                  Partial
                </li>
                <li className="flex items-center gap-1.5 text-warn">
                  <AlertTriangle size={13} aria-hidden="true" />
                  <span className="text-dim">Gap or reset</span>
                </li>
              </ul>
            </div>
            <EnergyChart model={model} meters={selected} unit={info.unit} theme={theme} />
            {model.flaggedBuckets > 0 && (
              <p className="mt-2 flex items-start gap-2 text-xs text-dim">
                <AlertTriangle size={14} className="mt-px shrink-0 text-warn" aria-hidden="true" />
                {model.flaggedBuckets} {model.flaggedBuckets === 1 ? 'period has' : 'periods have'}{' '}
                a communication gap or a meter counter reset. Resets are flagged and excluded, so
                they never show as a spike. Hover a marker for details.
              </p>
            )}
            <p className="mt-1 text-xs text-faint">
              Showing {model.rows[0]!.label} to {model.rows[model.rows.length - 1]!.label}. Periods
              with no readings are left blank.
            </p>
          </Card>

          {/* Breakdown */}
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
            <Card className="overflow-x-auto p-5" aria-label="Per-meter breakdown">
              <h2 className="font-display text-lg font-semibold">Breakdown by meter</h2>
              <table className="mt-3 w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="border-b border-line/40 text-left text-xs text-dim">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Meter
                    </th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">
                      Energy
                    </th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">
                      Share
                    </th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">
                      Peak {effGrain}
                    </th>
                    <th scope="col" className="py-2 text-right font-medium">
                      Data quality
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {model.meters.map((m, i) => {
                    const e = fmtEnergy(m.total, info.unit);
                    const pk = fmtEnergy(m.peak?.value ?? null, info.unit);
                    const issues: string[] = [];
                    if (m.partialBuckets) issues.push(`${m.partialBuckets} partial`);
                    if (m.gapBuckets) issues.push(`${m.gapBuckets} gap`);
                    if (m.resetBuckets) issues.push(`${m.resetBuckets} reset`);
                    return (
                      <tr key={m.id} className="border-b border-line/20 last:border-0">
                        <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                          <span className="inline-flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="h-2.5 w-2.5 rounded-sm"
                              style={{ background: meterColor(i) }}
                            />
                            {m.name}
                          </span>
                        </th>
                        <td className="num py-2.5 pr-3 text-right">
                          {e.text}{' '}
                          <span className="text-xs text-dim">{m.total === null ? '' : e.unit}</span>
                        </td>
                        <td className="py-2.5 pr-3 text-right">
                          <span className="inline-flex items-center justify-end gap-2">
                            <span
                              aria-hidden="true"
                              className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-raised sm:inline-block"
                            >
                              <span
                                className="block h-full rounded-full"
                                style={{ width: `${m.share ?? 0}%`, background: meterColor(i) }}
                              />
                            </span>
                            <span className="num w-12 text-right">
                              {m.share === null ? '—' : `${fmtNumber(m.share, 1)}%`}
                            </span>
                          </span>
                        </td>
                        <td className="num py-2.5 pr-3 text-right text-dim">
                          {m.peak ? `${pk.text} ${pk.unit}` : '—'}
                        </td>
                        <td className="py-2.5 text-right text-xs">
                          {m.total === null ? (
                            <span className="text-faint">No data</span>
                          ) : issues.length ? (
                            <span className="text-warn">{issues.join(', ')}</span>
                          ) : (
                            <span className="text-good">Complete</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t border-line/50 font-semibold">
                    <th scope="row" className="py-2.5 pr-3 text-left">
                      Total
                    </th>
                    <td className="num py-2.5 pr-3 text-right">
                      {total.text}{' '}
                      <span className="text-xs font-normal text-dim">
                        {model.total === null ? '' : total.unit}
                      </span>
                    </td>
                    <td className="num py-2.5 pr-3 text-right">
                      {model.total === null ? '—' : '100%'}
                    </td>
                    <td />
                    <td />
                  </tr>
                </tfoot>
              </table>
            </Card>
            <Card className="p-5" aria-label="Share of total">
              <h2 className="font-display text-lg font-semibold">Share of total</h2>
              <EnergyDonut model={model} meters={selected} unit={info.unit} theme={theme} />
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
