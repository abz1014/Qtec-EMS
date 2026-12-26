import {
  GAP_MDI_NOTE,
  GAP_OVER_24H_WARNING,
  GAP_WARNING_MINUTES,
  averageFigure,
  buildCoverage,
  estimatedEnergyNote,
  formatGapDuration,
  unallocatedNote,
  isIncomplete,
  makeNodeLayout,
  startOfSiteDay,
  type HierarchyKind,
  type MeterCoverage,
  SUB_HOUR_DAY_START_MESSAGE,
  isFromFeedersNote,
  isStoppedNote,
} from '@qtech-ems/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import {
  Button,
  EmptyState,
  Field,
  Panel,
  Pill,
  HScroll,
  Segmented,
  Select,
  Skeleton,
  TextInput,
} from '@/design';
import { EChart, buildBarOption, useChartPalette, useReducedMotion } from '@/design/charts';
import {
  toEnergy,
  useDevices,
  usePeriodCut,
  useTodayLabel,
  openRefetchMs,
} from '@/shared/api/queries';
import {
  productionRangeBlocked,
  readsMonthByMonth,
  useNodeEnergy,
} from '@/shared/api/energyQueries';
import type { EnergyGrain } from '@/shared/api/types';
import { fmtNumber, fmtPercent } from '@/shared/lib/format';
import { CoverageNote, MissingDash } from '@/shared/ui';
import {
  METRICS,
  PRESETS,
  bucketKwh,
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
import { useActiveSite } from '@/shared/site';
import { useEnergyAverage } from './useEnergyAverage';

const GRAINS: { value: EnergyGrain; label: string }[] = [
  { value: 'hour', label: 'Hour' },
  { value: 'day', label: 'Day' },
  { value: 'month', label: 'Month' },
];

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

function Tile({
  label,
  value,
  unit,
  note,
}: {
  label: string;
  value: string;
  unit?: string;
  note?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="text-xs font-semibold text-muted">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1 whitespace-nowrap">
        <span className="q-val text-3xl font-semibold">{value}</span>
        {unit && <span className="text-xs font-medium text-muted">{unit}</span>}
      </div>
      {note && <div className="mt-1 text-[11px] text-muted">{note}</div>}
    </div>
  );
}

/**
 * The site Total meter: the root's own Total, or the incomer of its only supply -> transformer branch
 * (supply and transformer levels are looked through per direct child, as in the API). With several
 * transformers there is no single Total line, so none is drawn.
 */
export function siteTotal<
  T extends {
    nodeId: string;
    parentId: string | null;
    kind: string;
    isTotal: boolean;
    deviceId: string | null;
  },
>(nodes: readonly T[], rootId: string, retired: ReadonlySet<string> = new Set()): T | null {
  const layout = makeNodeLayout(
    nodes.map((n) => ({
      id: n.nodeId,
      parentId: n.parentId,
      kind: n.kind as HierarchyKind,
      deviceId: n.deviceId,
      isTotal: n.isTotal,
    })),
    retired,
  )(rootId);
  const pick = layout.ownTotal ?? (layout.parts.length === 1 ? layout.parts[0]!.inc : null);
  return pick ? (nodes.find((n) => n.nodeId === pick.id) ?? null) : null;
}

export function EnergyPage() {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const devices = useDevices();
  // A link can preselect the view: ?preset=today|yesterday|7d|month|30d|custom&from=&to=&metric=&meters=a,b
  const [params] = useSearchParams();
  const [preset, setPreset] = useState<PresetKey>(() => {
    const p = params.get('preset');
    return PRESETS.some((x) => x.key === p) ? (p as PresetKey) : 'today';
  });
  const [grain, setGrain] = useState<EnergyGrain>(() => {
    const p = params.get('preset');
    return PRESETS.some((x) => x.key === p) && p !== 'custom'
      ? defaultGrain(p as PresetKey)
      : 'hour';
  });
  const [metric, setMetric] = useState<MetricKey>(() => {
    const m = params.get('metric');
    return METRICS.some((x) => x.key === m) ? (m as MetricKey) : 'e_act_del';
  });
  const [excluded, setExcluded] = useState<string[]>([]);
  const dateParam = (k: string, fallback: number) => {
    const v = params.get(k);
    return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : toDateInput(fallback);
  };
  const [customFrom, setCustomFrom] = useState(() =>
    dateParam('from', Date.now() - 6 * 86_400_000),
  );
  const [customTo, setCustomTo] = useState(() => dateParam('to', Date.now()));

  const info = metricInfo(metric);
  // Every range is cut on the production day of the site (F-1b, owner answer C3).
  const cut = usePeriodCut();
  const todayText = useTodayLabel();
  // The range only moves at the day start, so a fresh `now` per preset change is enough.
  const range: Range | null = useMemo(
    () =>
      preset === 'custom'
        ? customRange(customFrom, customTo, cut)
        : presetRange(preset, Date.now(), cut),
    [preset, customFrom, customTo, cut],
  );
  const hourOk = range ? hourGrainAllowed(range) : true;
  const effGrain: EnergyGrain = grain === 'hour' && !hourOk ? 'day' : grain;

  // "This month" and longer are re-read every 5 minutes; a custom or closed range never changes
  const refetchMs =
    preset === 'custom' || preset === 'yesterday'
      ? false
      : openRefetchMs(preset === 'month' || preset === '30d');
  const node = useNodeEnergy(
    range
      ? {
          tagKey: metric,
          from: toSiteIso(range.from),
          to: toSiteIso(range.to),
          grain: effGrain,
          cut: range.cut ?? null,
        }
      : null,
    { refetchMs },
  );
  const energyData = useMemo(() => (node.data ? toEnergy(node.data) : undefined), [node.data]);
  const tree = useMemo(() => {
    const nodes = node.data?.nodes ?? [];
    const root = nodes.find((n) => n.parentId === null);
    if (!root) return null;
    // a retired (disabled) meter is never the Total line
    const retired = new Set((devices.data ?? []).filter((d) => !d.enabled).map((d) => d.id));
    const total = siteTotal(nodes, root.nodeId, retired);
    // Meters that are not a Total meter at any level: the children whose shares make 100 %.
    const placed = new Set(
      nodes.filter((n) => n.kind === 'meter' && n.deviceId && !n.isTotal).map((n) => n.deviceId!),
    );
    return { root, total: total ?? null, placed };
  }, [node.data, devices.data]);
  const meters = useMemo(
    () =>
      (devices.data ?? [])
        .filter((d) => d.enabled && (!tree || tree.placed.has(d.id)))
        .map((d) => ({ id: d.id, name: d.name })),
    [devices.data, tree],
  );
  const selected = useMemo(
    () => meters.filter((m) => !excluded.includes(m.id)),
    [meters, excluded],
  );
  const allSelected = selected.length === meters.length;
  // apply ?meters= once, when the meter list is known (at least one meter always stays selected)
  const meterParam = params.get('meters');
  const meterParamApplied = useRef(false);
  useEffect(() => {
    if (meterParamApplied.current || !meterParam || meters.length === 0) return;
    meterParamApplied.current = true;
    const want = new Set(meterParam.split(','));
    if (meters.some((m) => want.has(m.id)))
      setExcluded(meters.filter((m) => !want.has(m.id)).map((m) => m.id));
  }, [meterParam, meters]);
  const notInTree = useMemo(() => {
    const names = new Map((devices.data ?? []).map((d) => [d.id, d.name]));
    return (node.data?.unassigned ?? []).map((id) => names.get(id) ?? id);
  }, [node.data, devices.data]);

  // month bars read one production month at a time start at the day start: the axis must start there too
  const cutMonths =
    !!range &&
    readsMonthByMonth({
      grain: effGrain,
      from: toSiteIso(range.from),
      to: toSiteIso(range.to),
      cut: range.cut ?? null,
    });
  const model = useMemo(
    () =>
      range
        ? buildEnergyModel(energyData, selected, {
            range: cutMonths ? { ...range, cutMonths } : range,
            grain: effGrain,
            metric,
          })
        : null,
    [energyData, selected, range, cutMonths, effGrain, metric],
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

  const colorOf = (id: string) => {
    const i = selected.findIndex((m) => m.id === id);
    return i < 0 ? 'transparent' : (palette.series[i % palette.series.length] ?? palette.brand);
  };
  const hasData = !!model && model.rows.length > 0;
  const incomerLines = [...new Set(node.data?.warnings ?? [])].filter(
    (w) => isFromFeedersNote(w) || isStoppedNote(w),
  );
  const refreshing = node.isFetching && !node.isPending;
  // Total in range: the Total meter (or the sum of the top-level nodes without one) when every
  // meter is shown; the sum of the chosen meters otherwise. Never the Total plus its own feeders.
  const rootNode = tree?.root;
  const grandTotal = allSelected && rootNode ? rootNode.total : (model?.total ?? null);
  const unmetered = allSelected && rootNode ? rootNode.unmeteredTotal : null;
  // gaps over 7 days are in no bucket and not in the total: shown as their own line (owner answer 172)
  const unallocated =
    allSelected && rootNode
      ? (rootNode.unallocated ?? 0)
      : selected.reduce(
          (a, m) => a + (node.data?.devices.find((d) => d.deviceId === m.id)?.unallocated ?? 0),
          0,
        );
  // B-2: which meters have no data. All meters shown: what the API says (with the reason). A chosen subset: the
  // chosen meters that have no data (the reason is borrowed from the API's list by meter when it has one).
  const nodeDevice = new Map((node.data?.nodes ?? []).map((n) => [n.nodeId, n.deviceId] as const));
  const reasonByDevice = new Map(
    (node.data?.nodes ?? []).flatMap((n) =>
      [...(n.coverage?.missing ?? []), ...(n.unmeteredCoverage?.missing ?? [])].flatMap((m) => {
        const d = m.id ? nodeDevice.get(m.id) : null;
        return d && m.reason ? [[d, m.reason] as const] : [];
      }),
    ),
  );
  const selectionCoverage: MeterCoverage | null = model
    ? buildCoverage(
        model.meters.map((m) => ({
          id: m.id,
          name: m.name,
          hasData: m.total !== null,
          reason: reasonByDevice.get(m.id) ?? null,
          // the API's share of the period for this meter (answers 18, 19)
          pct: node.data?.devices.find((d) => d.deviceId === m.id)?.coverage ?? null,
        })),
      )
    : null;
  const totalCoverage = allSelected && rootNode ? (rootNode.coverage ?? null) : selectionCoverage;
  // the Metered total is the sum of the plain meters shown, so its note is about those meters
  const meteredCoverage = selectionCoverage;
  // the remainder row exists whenever the site has a Total meter; a dash when any meter is missing
  const showUnmetered =
    unmetered !== null || (allSelected && !!rootNode && isIncomplete(rootNode.unmeteredCoverage));
  const unmeteredPct = allSelected && rootNode ? rootNode.unmeteredPct : null;
  const total = fmtEnergy(grandTotal, info.unit);
  const metered = fmtEnergy(model?.total ?? null, info.unit);
  const unmeteredFmt = fmtEnergy(unmetered, info.unit);
  const totalMeterId = tree?.total?.deviceId ?? null;
  const totalLine = useMemo(() => {
    if (!totalMeterId || !energyData || !model) return null;
    const t = energyData.tags.find((x) => x.deviceId === totalMeterId);
    if (!t) return null;
    const by = new Map(t.series.map((b) => [Date.parse(b.ts), bucketKwh(b, t.unit)]));
    return model.rows.map((r) => by.get(r.ts) ?? null);
  }, [totalMeterId, energyData, model]);
  // Peak and average follow the Total meter when it is drawn; otherwise the sum of the meters.
  const peakInfo = useMemo(() => {
    if (!model) return null;
    if (!(allSelected && totalLine)) return model.peak;
    let best: { ts: number; value: number; label: string } | null = null;
    model.rows.forEach((r, i) => {
      const v = totalLine[i];
      if (v != null && (!best || v > best.value)) best = { ts: r.ts, value: v, label: r.longLabel };
    });
    return best ?? model.peak;
  }, [model, totalLine, allSelected]);
  // Average: the one calculation of the Energy Usage report (energyAverage.ts), over the meter whose total is shown:
  // the Total meter when every meter is selected, otherwise the chosen meters. Hours with data come from hour-grain
  // energy, read here for the day and month grains.
  const avgMeterIds = useMemo(
    () => (allSelected && totalMeterId ? [totalMeterId] : selected.map((m) => m.id)),
    [allSelected, totalMeterId, selected],
  );
  const { siteId, isLoading: sitesLoading } = useActiveSite();
  const avgData = useEnergyAverage({
    siteId,
    deviceIds: avgMeterIds,
    tagKey: metric,
    from: range?.from ?? 0,
    to: range?.to ?? 0,
    unit: effGrain,
    enabled: !!range && !sitesLoading,
    // re-read with the figures above it; a custom or closed period never changes
    refetchMs: preset === 'custom' ? undefined : refetchMs,
  });
  const average = useMemo(
    () => (avgData.basis ? averageFigure(grandTotal, avgData.basis) : null),
    [avgData.basis, grandTotal],
  );
  const avg = fmtEnergy(average?.value ?? null, info.unit);
  const peak = fmtEnergy(peakInfo?.value ?? null, info.unit);
  const ranking = useMemo(
    () =>
      [...(model?.meters ?? [])].sort(
        (a, b) => (b.total ?? Number.NEGATIVE_INFINITY) - (a.total ?? Number.NEGATIVE_INFINITY),
      ),
    [model],
  );
  const top = ranking[0]?.total != null ? ranking[0] : null;

  // Only the bucket that is still accumulating is hatched.
  const inProgress = useMemo(() => {
    if (!model || !range) return -1;
    const now = Date.now();
    return model.rows.findIndex((r, i) => {
      const next = model.rows[i + 1]?.ts ?? Infinity;
      return r.ts <= now && now < next && now < range.to;
    });
  }, [model, range]);

  const option = useMemo(
    () =>
      model
        ? buildBarOption({
            categories: model.rows.map((r) => r.label),
            series: [
              ...selected.map((m, i) => ({
                name: m.name,
                stack: 'energy',
                color: palette.series[i % palette.series.length],
                values: model.rows.map((r) => r.cells[m.id]?.value ?? null),
              })),
              ...(totalLine && tree?.total
                ? [
                    {
                      name: `${tree.total.name} (total meter)`,
                      line: true,
                      color: palette.ink,
                      values: totalLine,
                    },
                  ]
                : []),
            ],
            palette,
            reducedMotion: reduced,
            unit: info.unit,
            inProgressIndex: inProgress >= 0 ? inProgress : undefined,
          })
        : null,
    [model, selected, palette, reduced, info.unit, inProgress, totalLine, tree],
  );

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Energy</h1>
          <p className="mt-1 text-sm text-muted">
            How much energy each meter used. All times are Asia/Karachi.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span role="status" className="text-xs text-muted" aria-live="polite">
            {refreshing ? 'Refreshing…' : node.isSuccess ? 'Up to date' : ''}
          </span>
          <Button
            disabled={!hasData}
            onClick={() =>
              model &&
              downloadCsv(
                `energy_${metric}_${effGrain}_${toDateInput(range!.from)}_${toDateInput(range!.to - 1)}.csv`,
                energyCsv(model, selected, info.unit),
              )
            }
          >
            <Download size={14} aria-hidden="true" />
            Export CSV
          </Button>
        </div>
      </header>

      <Panel aria-label="Energy controls">
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <HScroll>
            <Segmented
              aria-label="Range"
              value={preset}
              onChange={pickPreset}
              options={PRESETS.map((p) => ({
                value: p.key,
                label: p.key === 'today' ? todayText : p.label,
              }))}
            />
          </HScroll>
          <Segmented
            aria-label="Grain"
            value={effGrain}
            onChange={setGrain}
            options={GRAINS.map((g) => ({
              ...g,
              disabled: g.value === 'hour' && !hourOk,
              title:
                g.value === 'hour' && !hourOk ? 'Hourly data is limited to 62 days' : undefined,
            }))}
          />
          <Field label="Metric">
            <Select
              className="q-input-sm"
              value={metric}
              onChange={(e) => setMetric(e.target.value as MetricKey)}
            >
              {METRICS.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label} ({m.unit})
                </option>
              ))}
            </Select>
          </Field>
          {preset === 'custom' && (
            <>
              <Field label="From">
                <TextInput
                  type="date"
                  value={customFrom}
                  max={customTo}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
              </Field>
              <Field
                label="To"
                error={!range ? 'Pick an end date on or after the start date.' : undefined}
              >
                <TextInput
                  type="date"
                  value={customTo}
                  min={customFrom}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </Field>
            </>
          )}
        </div>
        <div role="group" aria-label="Meters" className="mt-4 flex flex-wrap items-center gap-2">
          <span className="mr-1 text-xs font-semibold text-muted">Meters</span>
          {meters.map((m) => {
            const on = !excluded.includes(m.id);
            return (
              <button
                key={m.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggleMeter(m.id)}
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  on
                    ? 'border-[var(--line-solid)] bg-head text-ink'
                    : 'border-[var(--hairline)] bg-transparent text-muted'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 rounded-[3px]"
                  style={{
                    background: on ? colorOf(m.id) : 'transparent',
                    boxShadow: on ? undefined : 'inset 0 0 0 1px currentColor',
                  }}
                />
                {m.name}
              </button>
            );
          })}
          {devices.isPending && <span className="text-xs text-muted">Loading meters…</span>}
          {notInTree.length > 0 && (
            <span className="basis-full text-xs text-muted">
              Not in the hierarchy, so left out: {notInTree.join(', ')}.
            </span>
          )}
        </div>
      </Panel>

      {/* a long custom range starts at the day start but its bars are whole calendar days (no cut) */}
      {range && !range.cut && startOfSiteDay(range.from) !== range.from && (
        <p className="text-xs text-muted">
          This range is longer than 62 days, so its days and months are cut at midnight, not on the
          production day. The first and last bars are part days.
        </p>
      )}

      {devices.isError ? (
        <EmptyState title="Can't load the meter list" description={`${devices.error.message}.`} />
      ) : node.isError && !node.data ? (
        <div role="alert">
          <EmptyState
            title="Can't load energy data"
            description={`${node.error.message}.`}
            action={<Button onClick={() => void node.refetch()}>Try again</Button>}
          />
        </div>
      ) : range && productionRangeBlocked(range.cut, range.from, range.to) ? (
        // nothing is requested for such a range, so it would otherwise load for ever
        <div role="alert">
          <EmptyState title="Can't load energy data" description={SUB_HOUR_DAY_START_MESSAGE} />
        </div>
      ) : !model || (node.isPending && selected.length > 0) ? (
        <div role="status" aria-label="Loading energy">
          <Skeleton height={320} />
        </div>
      ) : !hasData ? (
        <EmptyState
          title="No energy recorded in this range"
          description="Pick a wider range or another metric. Periods without readings are left empty, never shown as 0."
        />
      ) : (
        <>
          {/* the API says where a total is the feeders' sum, or stops at a retirement date (F-11) */}
          {incomerLines.length > 0 && (
            <p className="text-xs text-muted" role="note" data-testid="incomer-note">
              {incomerLines.join(' ')}
            </p>
          )}
          <Panel aria-label="Key figures">
            <div className="grid grid-cols-2 gap-x-6 gap-y-5 lg:grid-cols-4">
              <div>
                <Tile
                  label={allSelected ? 'Total in range' : 'Selected meters'}
                  value={grandTotal === null ? 'No data' : total.text}
                  unit={grandTotal === null ? undefined : total.unit}
                  note={
                    allSelected && tree?.total
                      ? `${tree.total.name}, total meter`
                      : allSelected && tree
                        ? 'Sum of the top-level nodes'
                        : undefined
                  }
                />
                <CoverageNote coverage={totalCoverage} className="mt-1 text-[11px] text-muted" />
                {unallocated > 0 && (
                  <div className="mt-1 text-[11px] text-muted">
                    {unallocatedNote(unallocated, info.unit)}
                  </div>
                )}
                {model.partialBuckets > 0 && (
                  <div className="mt-1 text-[11px] text-muted">
                    Includes {model.partialBuckets} partial{' '}
                    {model.partialBuckets === 1 ? 'bucket' : 'buckets'}
                  </div>
                )}
              </div>
              <Tile
                label={`Highest ${effGrain}`}
                value={peakInfo ? peak.text : 'No data'}
                unit={peakInfo ? peak.unit : undefined}
                note={peakInfo?.label}
              />
              <Tile
                label={average?.label ?? 'Average'}
                value={
                  avgData.isError || avgData.pending
                    ? '\u2014'
                    : average?.value == null
                      ? 'No data'
                      : avg.text
                }
                unit={
                  avgData.isError || avgData.pending || average?.value == null
                    ? undefined
                    : avg.unit
                }
                note={avgData.isError ? 'Could not be counted just now' : average?.note}
              />
              <Tile
                label="Largest share"
                value={top ? fmtPercent(top.share ?? null, 0) : 'No data'}
                note={top?.name}
              />
            </div>
          </Panel>

          <Panel
            aria-label="Energy over time"
            title={`${info.label} per ${effGrain}`}
            actions={
              <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                <span
                  aria-hidden="true"
                  className="q-nd-hatch inline-block h-2.5 w-4 rounded-sm border border-[var(--line-solid)]"
                />
                Still accumulating
              </span>
            }
          >
            {option && <EChart option={option} height={360} />}
            {model.flaggedBuckets > 0 && (
              <p className="mt-2 text-xs text-muted">
                {model.flaggedBuckets} {model.flaggedBuckets === 1 ? 'period has' : 'periods have'}{' '}
                a communication gap or a meter counter reset. Resets are flagged and excluded, so
                they never show as a spike.
                {model.gapMinutes > 0 && (
                  <>
                    {' '}
                    {estimatedEnergyNote(model.gapMinutes)}. {GAP_MDI_NOTE}.
                    {model.longestGapMinutes > GAP_WARNING_MINUTES && <> {GAP_OVER_24H_WARNING}.</>}
                  </>
                )}
              </p>
            )}
            <p className="mt-1 text-xs text-muted">
              Showing {model.rows[0]!.label} to {model.rows[model.rows.length - 1]!.label}. Periods
              with no readings are left blank.
            </p>
          </Panel>

          <Panel aria-label="Per-meter breakdown" title="Ranking by meter">
            <HScroll role="region" aria-label="Ranking by meter table" tabIndex={0}>
              <table className="w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted">
                    <th scope="col" className="py-2 pr-3 font-semibold">
                      Meter
                    </th>
                    <th scope="col" className="py-2 pr-3 text-right font-semibold">
                      Energy
                    </th>
                    <th scope="col" className="py-2 pr-3 text-right font-semibold">
                      Share
                    </th>
                    <th scope="col" className="py-2 pr-3 text-right font-semibold">
                      Highest {effGrain} ({info.unit})
                    </th>
                    <th scope="col" className="py-2 text-right font-semibold">
                      Data quality
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {ranking.map((m) => {
                    const e = fmtEnergy(m.total, info.unit);
                    const pk = fmtEnergy(m.peak?.value ?? null, info.unit);
                    const issues: string[] = [];
                    if (m.partialBuckets) issues.push(`${m.partialBuckets} partial`);
                    if (m.gapMinutes) issues.push(`${formatGapDuration(m.gapMinutes)} estimated`);
                    if (m.resetBuckets) issues.push(`${m.resetBuckets} reset`);
                    return (
                      <tr key={m.id} className="border-t border-[var(--hairline-soft)]">
                        <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                          <span className="inline-flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="h-2.5 w-2.5 rounded-[3px]"
                              style={{ background: colorOf(m.id) }}
                            />
                            {m.name}
                          </span>
                        </th>
                        <td className="q-val whitespace-nowrap py-2.5 pr-3 text-right">
                          {m.total === null ? (
                            <span className="text-muted">Not measured</span>
                          ) : (
                            <>
                              {e.text} <span className="text-xs text-muted">{e.unit}</span>
                            </>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 text-right">
                          <span className="inline-flex items-center justify-end gap-2">
                            <span
                              aria-hidden="true"
                              className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-head sm:inline-block"
                            >
                              <span
                                className="block h-full rounded-full"
                                style={{ width: `${m.share ?? 0}%`, background: colorOf(m.id) }}
                              />
                            </span>
                            <span className="q-val w-12 text-right">
                              {m.share === null ? '—' : `${fmtNumber(m.share, 1)}%`}
                            </span>
                          </span>
                        </td>
                        <td className="q-val py-2.5 pr-3 text-right text-muted">
                          {m.peak ? `${pk.text} ${pk.unit}` : '—'}
                        </td>
                        <td className="py-2.5 text-right text-xs">
                          {m.total === null ? (
                            <Pill tone="nd" shape>
                              No data
                            </Pill>
                          ) : issues.length ? (
                            <Pill tone="warn" shape>
                              {issues.join(', ')}
                            </Pill>
                          ) : (
                            <Pill tone="ok" shape>
                              Complete
                            </Pill>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t border-[var(--hairline)] font-semibold">
                    <th scope="row" className="py-2.5 pr-3 text-left">
                      Metered total
                      <CoverageNote
                        coverage={meteredCoverage}
                        className="mt-0.5 text-[11px] font-normal text-muted"
                      />
                    </th>
                    <td className="q-val whitespace-nowrap py-2.5 pr-3 text-right">
                      {model.total === null ? (
                        '—'
                      ) : (
                        <>
                          {metered.text}{' '}
                          <span className="text-xs font-normal text-muted">{metered.unit}</span>
                        </>
                      )}
                    </td>
                    <td className="q-val whitespace-nowrap py-2.5 pr-3 text-right">
                      {model.total === null ? '—' : '100%'}
                    </td>
                    <td />
                    <td />
                  </tr>
                  {showUnmetered && (
                    <tr className="border-t border-[var(--hairline-soft)]">
                      <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                        Unmetered / loss
                        {unmetered === null && (
                          <CoverageNote
                            coverage={rootNode?.unmeteredCoverage}
                            className="mt-0.5 text-[11px] font-normal text-muted"
                          />
                        )}
                      </th>
                      <td className="q-val whitespace-nowrap py-2.5 pr-3 text-right">
                        {unmetered === null ? (
                          <MissingDash />
                        ) : (
                          <>
                            {unmeteredFmt.text}{' '}
                            <span className="text-xs text-muted">{unmeteredFmt.unit}</span>
                          </>
                        )}
                      </td>
                      <td className="q-val py-2.5 pr-3 text-right text-muted">
                        {unmeteredPct === null ? '—' : `${fmtNumber(unmeteredPct, 1)}% of total`}
                      </td>
                      <td />
                      <td className="py-2.5 text-right text-xs text-muted">Energy balance</td>
                    </tr>
                  )}
                  {allSelected && rootNode?.total != null && tree?.total && (
                    <tr className="border-t border-[var(--hairline-soft)]">
                      <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                        {tree.total.name} (total meter)
                      </th>
                      <td className="q-val whitespace-nowrap py-2.5 pr-3 text-right">
                        {total.text} <span className="text-xs text-muted">{total.unit}</span>
                      </td>
                      <td />
                      <td />
                      <td className="py-2.5 text-right text-xs text-muted">Reference</td>
                    </tr>
                  )}
                </tfoot>
              </table>
            </HScroll>
          </Panel>
        </>
      )}
    </div>
  );
}
