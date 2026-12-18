import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQueries } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import {
  Button,
  EmptyState,
  Field,
  HScroll,
  Panel,
  Segmented,
  Select,
  Skeleton,
  TextInput,
} from '@/design';
import { EChart, buildLineOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { api } from '@/shared/api/client';
import { queryKeys, usePeriodCut, useTodayLabel } from '@/shared/api/queries';
import type { DeviceTag, Trend } from '@/shared/api/types';
import {
  SourcesPicker,
  resolveSources,
  unassignedKey,
  useHierarchy,
  type ResolvedSource,
  RETIRED_NOT_COUNTED,
} from '@/shared/hierarchy';
import { fmtNumber } from '@/shared/lib/format';
import { fmtSiteDateTime, fmtSiteTime } from '@/shared/lib/time';
import { useActiveSite } from '@/shared/site';
import { toSiteIso } from '@/features/energy/model';
import {
  MAX_GROUP_METERS,
  MAX_SERIES,
  QUANTITIES,
  WINDOWS,
  buildSeries,
  centredRange,
  fromDateTimeInput,
  isLive,
  parseInstant,
  parseQuantity,
  quantityInfo,
  rangeProblem,
  toDateTimeInput,
  trendCsv,
  unionTimes,
  windowRange,
  type QuantityKey,
  type SeriesSpec,
  type TimeRange,
  type WindowKey,
} from './model';

const MAX_POINTS = 1500;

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

/** Meter node (or the unassigned entry) a deep-linked device id corresponds to. */
function selectionFor(deviceId: string, nodes: { id: string; deviceId?: string | null }[]): string {
  return nodes.find((n) => n.deviceId === deviceId)?.id ?? unassignedKey(deviceId);
}

function stamp(ms: number) {
  return new Date(ms + 5 * 3_600_000).toISOString().slice(0, 16).replace(/[-:T]/g, '');
}

export function PowerTrendsPage() {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const [params] = useSearchParams();
  const { siteId } = useActiveSite();
  const hier = useHierarchy(siteId);

  const [quantity, setQuantity] = useState<QuantityKey>(() => parseQuantity(params.get('qty')));
  // A link can open the page on a window: ?at=<instant> (+/- 1 h) or ?from=&to=.
  const link = useMemo(() => {
    const at = parseInstant(params.get('at'));
    if (at !== null) return { range: centredRange(at), at };
    const from = parseInstant(params.get('from'));
    const to = parseInstant(params.get('to'));
    if (from !== null && to !== null && to > from) return { range: { from, to }, at: null };
    return null;
    // read once: the link only seeds the page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [win, setWin] = useState<WindowKey>(link ? 'custom' : 'yesterday');
  const [customFrom, setCustomFrom] = useState(() =>
    toDateTimeInput(link?.range.from ?? Date.now() - 6 * 3_600_000),
  );
  const [customTo, setCustomTo] = useState(() => toDateTimeInput(link?.range.to ?? Date.now()));
  const [eventAt, setEventAt] = useState<number | null>(link?.at ?? null);

  // `now` moves once a minute while the window ends at now.
  const [now, setNow] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  useEffect(() => {
    if (!isLive(win)) return;
    const t = setInterval(() => setNow(Math.floor(Date.now() / 60_000) * 60_000), 60_000);
    return () => clearInterval(t);
  }, [win]);

  const cut = usePeriodCut();
  const todayText = useTodayLabel();
  const range: TimeRange | null = useMemo(() => {
    if (win !== 'custom') return windowRange(win, now, cut);
    const a = fromDateTimeInput(customFrom);
    const b = fromDateTimeInput(customTo);
    return a === null || b === null ? null : { from: a, to: b };
  }, [win, now, customFrom, customTo, cut]);
  const problem = win === 'custom' ? rangeProblem(range) : null;
  const okRange = problem ? null : range;
  const fromIso = okRange ? toSiteIso(okRange.from) : '';
  const toIso = okRange ? toSiteIso(okRange.to) : '';

  /* ----- sources ----- */
  const [selection, setSelection] = useState<string[] | null>(null);
  const [capNote, setCapNote] = useState(false);
  const hierarchy = hier.data;
  useEffect(() => {
    if (selection !== null || !hierarchy) return;
    const meterNodes = hierarchy.nodes.filter((n) => n.kind === 'meter' && n.deviceId);
    const wanted = params.get('meters')?.split(',').filter(Boolean);
    if (wanted && wanted.length) {
      setSelection(wanted.slice(0, MAX_SERIES).map((d) => selectionFor(d, meterNodes)));
      return;
    }
    // Nothing asked for: the first two meters, so the overlay is never empty.
    setSelection(
      [
        ...meterNodes.map((n) => n.id),
        ...hierarchy.unassigned.map((d) => unassignedKey(d.id)),
      ].slice(0, 2),
    );
    // seed once, when the hierarchy arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hierarchy]);

  const pickSources = (next: string[]) => {
    setCapNote(next.length > MAX_SERIES);
    setSelection(next.slice(0, MAX_SERIES));
  };

  const q = quantityInfo(quantity);
  const resolved: ResolvedSource[] = useMemo(
    () => (hierarchy && selection ? resolveSources(selection, hierarchy) : []),
    [hierarchy, selection],
  );
  const { specs, skipped } = useMemo(() => {
    const specs: SeriesSpec[] = [];
    const skipped: string[] = [];
    for (const s of resolved) {
      if (s.deviceIds.length === 0)
        skipped.push(`${s.label}: ${s.retiredExcluded ? RETIRED_NOT_COUNTED : 'no meters'}`);
      else if (s.deviceIds.length > 1 && !q.additive)
        skipped.push(`${s.label}: a group of ${s.meterCount} meters can only be summed for power`);
      else if (s.deviceIds.length > MAX_GROUP_METERS)
        skipped.push(`${s.label}: more than ${MAX_GROUP_METERS} meters, pick a smaller group`);
      else
        specs.push({
          id: s.selectionId,
          name: s.retiredDeviceIds.length > 0 ? `${s.label} (retired)` : s.label,
          deviceIds: s.deviceIds,
        });
    }
    return { specs, skipped };
  }, [resolved, q.additive]);
  const deviceIds = useMemo(() => [...new Set(specs.flatMap((s) => s.deviceIds))], [specs]);

  /* ----- which quantities the meters' templates provide ----- */
  const tagQs = useQueries({
    queries: deviceIds.map((id) => ({
      queryKey: queryKeys.deviceTags(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => api.deviceTags(id, signal),
      staleTime: 5 * 60_000,
    })),
  });
  const tagsLoaded = deviceIds.length > 0 && tagQs.every((t) => t.isSuccess);
  const available = useMemo(() => {
    if (!tagsLoaded) return null;
    const keys = new Set<string>();
    for (const t of tagQs) for (const tag of (t.data ?? []) as DeviceTag[]) keys.add(tag.key);
    return keys;
  }, [tagsLoaded, tagQs]);

  /* ----- data ----- */
  const trendQs = useQueries({
    queries: deviceIds.map((id) => ({
      queryKey: ['trend-overlay', id, q.tag, fromIso, toIso] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(id, q.tag, { from: fromIso, to: toIso, maxPoints: MAX_POINTS }, signal),
      enabled: !!okRange,
      retry: false,
      placeholderData: keepPreviousData,
    })),
  });
  const pending = trendQs.some((t) => t.isPending && t.fetchStatus !== 'idle');
  const failed = trendQs.filter((t) => t.isError);
  // changes only when a query's data does (the array of queries is a new object every render)
  const dataSig = trendQs.map((t) => t.dataUpdatedAt).join(',');
  const trendMap = useMemo(() => {
    const m = new Map<string, Trend | undefined>();
    deviceIds.forEach((id, i) => m.set(id, trendQs[i]?.data));
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceIds, dataSig]);
  const series = useMemo(
    () => specs.map((s) => buildSeries(s, trendMap, q.unit)),
    [specs, trendMap, q.unit],
  );
  const times = useMemo(() => unionTimes(series), [series]);
  const hasPoints = series.some((s) => s.latest !== null);

  const unit = series.find((s) => s.unit)?.unit ?? q.unit;
  const option = useMemo(
    () =>
      okRange
        ? buildLineOption({
            series: series.map((s) => ({ name: s.name, points: s.points })),
            palette,
            reducedMotion: reduced,
            unit,
            digits: q.digits,
            legend: false,
            markNoData: series.length === 1,
            xRange: okRange,
            includeZero: q.includeZero,
            yMax: q.yMax,
          })
        : null,
    [series, palette, reduced, unit, q, okRange],
  );
  const colorOf = (i: number) => palette.series[i % palette.series.length] ?? palette.brand;

  const rangeText = okRange
    ? `${fmtSiteDateTime(okRange.from)} to ${fmtSiteDateTime(okRange.to)}`
    : '';
  const noSelection = !!selection && selection.length === 0;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Power &amp; quantities</h1>
          <p className="mt-1 text-sm text-muted">
            Overlay up to {MAX_SERIES} meters on one chart. All times are Asia/Karachi.
          </p>
        </div>
        <Button
          disabled={!hasPoints || !okRange}
          onClick={() =>
            okRange &&
            downloadCsv(
              `trend_${q.key}_${stamp(okRange.from)}_${stamp(okRange.to)}.csv`,
              trendCsv(series, q.label.toLowerCase()),
            )
          }
        >
          <Download size={14} aria-hidden="true" />
          Export CSV
        </Button>
      </header>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <Panel aria-label="Sources" title="Sources">
          <SourcesPicker
            siteId={siteId}
            value={selection ?? []}
            onChange={pickSources}
            label="Trend sources"
          />
          {capNote && (
            <p role="status" className="mt-2 text-xs text-muted">
              At most {MAX_SERIES} sources can be overlaid. The first {MAX_SERIES} are kept.
            </p>
          )}
        </Panel>

        <div className="min-w-0 space-y-5">
          <Panel aria-label="Trend controls">
            <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
              <HScroll>
                <Segmented
                  aria-label="Window"
                  value={win}
                  onChange={(k: WindowKey) => {
                    setWin(k);
                    if (k !== 'custom') setEventAt(null);
                  }}
                  options={WINDOWS.map((w) => ({
                    value: w.key,
                    label: w.key === 'today' ? todayText : w.label,
                  }))}
                />
              </HScroll>
              <Field label="Quantity">
                <Select
                  className="q-input-sm"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value as QuantityKey)}
                >
                  {QUANTITIES.map((o) => (
                    <option
                      key={o.key}
                      value={o.key}
                      disabled={!!available && !available.has(o.tag)}
                    >
                      {o.label}
                      {o.unit ? ` (${o.unit})` : ''}
                    </option>
                  ))}
                </Select>
              </Field>
              {win === 'custom' && (
                <>
                  <Field label="From">
                    <TextInput
                      type="datetime-local"
                      value={customFrom}
                      onChange={(e) => {
                        setCustomFrom(e.target.value);
                        setEventAt(null);
                      }}
                    />
                  </Field>
                  <Field label="To" error={problem ?? undefined}>
                    <TextInput
                      type="datetime-local"
                      value={customTo}
                      onChange={(e) => {
                        setCustomTo(e.target.value);
                        setEventAt(null);
                      }}
                    />
                  </Field>
                </>
              )}
            </div>
            {eventAt !== null && (
              <p className="mt-3 text-xs text-muted">
                Centred on the event at {fmtSiteDateTime(eventAt, true)}, 1 h either side.{' '}
                <Link to="/alarms/events" className="underline-offset-2 hover:underline">
                  Back to events
                </Link>
              </p>
            )}
          </Panel>

          {hier.isError ? (
            <div role="alert">
              <EmptyState
                title="Can't load the meter list"
                description={`${hier.error.message}.`}
                action={<Button onClick={() => void hier.refetch()}>Try again</Button>}
              />
            </div>
          ) : selection === null || (pending && !hasPoints) ? (
            <div role="status" aria-label="Loading trend">
              <Skeleton height={360} />
            </div>
          ) : noSelection || specs.length === 0 ? (
            <EmptyState
              title="Pick one or more meters"
              description={
                skipped.length
                  ? `${skipped.join('. ')}.`
                  : 'Choose meters or areas in the Sources list to draw them here.'
              }
            />
          ) : problem ? (
            <EmptyState title="Check the time range" description={problem} />
          ) : failed.length === trendQs.length && failed.length > 0 && !hasPoints ? (
            <div role="alert">
              <EmptyState
                title="Can't load the trend"
                description={`${(failed[0]!.error as Error).message}. The selected meters may not provide ${q.label.toLowerCase()}.`}
                action={
                  <Button onClick={() => trendQs.forEach((t) => void t.refetch())}>
                    Try again
                  </Button>
                }
              />
            </div>
          ) : (
            <Panel
              aria-label={`${q.label} over time`}
              title={`${q.label}${unit ? ` (${unit})` : ''}`}
            >
              {!hasPoints ? (
                <EmptyState
                  title="No readings in this window"
                  description="Pick a wider window. Periods without readings are left blank, never shown as 0."
                />
              ) : (
                option && <EChart option={option} height={360} />
              )}
              <ul aria-label="Legend" className="mt-3 grid gap-2 sm:grid-cols-2">
                {series.map((s, i) => (
                  <li
                    key={s.id}
                    className="flex items-center gap-2 rounded-lg border border-[var(--hairline)] px-3 py-2 text-sm"
                  >
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                      style={{ background: colorOf(i) }}
                    />
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">{s.name}</span>
                    <span className="q-val shrink-0 text-ink">
                      {s.latest ? fmtNumber(s.latest.value, q.digits) : '—'}
                      {s.latest && s.unit ? ` ${s.unit}` : ''}
                    </span>
                    {s.latest && (
                      <span className="shrink-0 text-xs text-muted">
                        at {fmtSiteTime(s.latest.ts)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {series.some((s) => s.missing.length > 0) && (
                <p className="mt-2 text-xs text-muted">
                  Some meters returned nothing for {q.label.toLowerCase()}:{' '}
                  {series
                    .filter((s) => s.missing.length > 0)
                    .map((s) => s.name)
                    .join(', ')}
                  . A meter whose template lacks this quantity is left blank.
                </p>
              )}
              {skipped.length > 0 && (
                <p className="mt-2 text-xs text-muted">Not drawn: {skipped.join('; ')}.</p>
              )}
              <p className="mt-1 text-xs text-muted" aria-live="polite">
                <span data-testid="point-count">{times.length}</span> points, {rangeText}. Latest
                value is the last reading in the window.
              </p>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
