import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { toSiteIso } from '@qtech-ems/contracts';
import { PresetChart, readPresetColors } from '@/design/charts/presets';
import { NO_SOURCES, lifecycle, useSourceDevices } from '@/features/dashboards/gadgets/data';
import { maxDemandScope } from '@/features/dashboards/gadgets/DemandMdi';
import type { GadgetContext } from '@/features/dashboards/gadgets/types';
import { request } from '@/shared/api/client';
import { useSiteSettings } from '@/shared/api/queries';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { fmtNumber } from '@/shared/lib/format';
import type { V2GadgetProps } from '../../registry';
import {
  EnState,
  axisLabel,
  csvLabel,
  mix,
  roundOrNull,
  usePublishCsv,
  useResolvedPeriod,
} from '../shared';
import {
  DEMAND_KEYS,
  axisOf,
  bucketRanges,
  combinePeaks,
  overallPeak,
  pickPeak,
  type BucketPeak,
  type StatEntryIn,
} from './model';

interface StatsResponse {
  stats: StatEntryIn[];
}

const DAY = 86_400_000;

/**
 * One `GET /devices/:id/stats` per meter and bucket (A1): the highest demand with its time. Buckets that
 * start after now are not asked for.
 */
function useBucketStats(
  ids: string[],
  ranges: Array<{ from: number; to: number }> | null,
  now: number,
) {
  const asked = (ranges ?? []).map((r) => (r.from < now ? r : null));
  const queries = ids.flatMap((id) =>
    asked.map((r) => ({
      queryKey: [
        'v2-demand-stats',
        id,
        r ? toSiteIso(r.from) : null,
        r ? toSiteIso(r.to) : null,
      ] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<StatsResponse>(
          `/devices/${encodeURIComponent(id)}/stats`,
          { keys: DEMAND_KEYS.join(','), from: toSiteIso(r!.from), to: toSiteIso(r!.to) },
          { signal },
        ),
      enabled: r !== null,
      refetchInterval: 60_000,
    })),
  );
  const results = useQueries({ queries });
  const n = asked.length;
  const perMeter: Array<Array<BucketPeak | undefined>> = ids.map((_, m) =>
    asked.map((r, i) => {
      const d = results[m * n + i]?.data;
      return r === null ? { kw: null, at: null } : d ? pickPeak(d.stats) : undefined;
    }),
  );
  return { results: results.filter((_, i) => asked[i % Math.max(n, 1)] !== null), perMeter };
}

/** The buckets before `end`; the last one stops there, the later ones are not asked for. */
const upTo = (ranges: Array<{ from: number; to: number }> | null, end: number) =>
  ranges?.map((r) =>
    r.from < end ? { from: r.from, to: Math.min(r.to, end) } : { from: Infinity, to: Infinity },
  ) ?? null;

/** Peak demand per day or month with its time and the contract MDI as a limit line (mockup `bar` / `groupedBar`). */
export function DemandMdiBody({ doc, period: preset, sources }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'last_30d', false);
  const now = period.now;
  const { query: devicesQ, devices } = useSourceDevices({
    deviceIds: sources.deviceIds,
  } as GadgetContext);
  const ids = useMemo(() => devices.map((d) => d.id), [devices]);
  const h = useHierarchy();
  const settings = useSiteSettings(h.data?.siteId);
  // The contract MDI is the site's: drawn for the site total only, never against a sub-selection.
  const rootId = useMemo(() => (h.data ? indexHierarchy(h.data).root?.id : undefined), [h.data]);
  const siteTotal =
    doc.sources.length === 0 ||
    (sources.groups?.length === 1 && sources.groups[0]!.selectionId === rootId);
  const mdi = siteTotal ? (settings.data?.contractMdiKw ?? null) : null;

  const starts = useMemo(() => axisOf(period.current, period.grain), [period]);
  const prevStarts = useMemo(
    () => (period.previous ? axisOf(period.previous, period.grain, starts.length) : null),
    [period, starts.length],
  );
  const curRanges = useMemo(
    () =>
      bucketRanges(
        starts,
        Math.min(period.current.to, now),
        starts.at(-1)! + (period.grain === 'month' ? 31 * DAY : DAY),
      ),
    [starts, period, now],
  );
  const prevRanges = useMemo(
    () =>
      prevStarts && period.previous
        ? bucketRanges(
            prevStarts,
            period.previous.to,
            prevStarts.at(-1)! + (period.grain === 'month' ? 31 * DAY : DAY),
          )
        : null,
    [prevStarts, period],
  );
  // no maximum demand while an incomer is missing: those meters' peaks are not asked for
  const curMax = maxDemandScope(
    sources.groups,
    ids,
    period.current.from,
    Math.min(period.current.to, now),
  );
  const prevMax = maxDemandScope(
    sources.groups,
    ids,
    period.previous?.from ?? period.current.from,
    period.previous?.to ?? period.current.to,
  );
  const curStats = useBucketStats(curMax.ids, upTo(curRanges, curMax.to), now);
  const prevStats = useBucketStats(prevMax.ids, prevRanges && upTo(prevRanges, prevMax.to), now);
  // useQueries yields new arrays every render: key the per-meter peaks by value so the memos below hold
  // (an unstable CSV table would re-register with the card on every render).
  const curKey = JSON.stringify(curStats.perMeter);
  const prevKey = JSON.stringify(prevStats.perMeter);
  const model = useMemo(
    () => ({
      current: combinePeaks(starts, JSON.parse(curKey) as Array<Array<BucketPeak | undefined>>),
      previous: prevStarts
        ? combinePeaks(prevStarts, JSON.parse(prevKey) as Array<Array<BucketPeak | undefined>>)
        : null,
    }),
    [curKey, prevKey, starts, prevStarts],
  );
  const cur = curStats;
  const prev = prevStats;

  const span = period.current.to - period.current.from;
  const csv = useMemo(
    () => ({
      headers: [
        period.grain === 'month' ? 'Month' : 'Day',
        ...(model.previous ? ['Previous peak (kW)'] : []),
        curMax.ids.length > 1 ? 'Peak demand (kW, sum of meter peaks)' : 'Peak demand (kW)',
        'At',
      ],
      rows: starts.map((t, i) => [
        csvLabel(t, period.grain),
        ...(model.previous ? [roundOrNull(model.previous.peak[i])] : []),
        roundOrNull(model.current.peak[i]),
        model.current.at[i] == null ? null : new Date(model.current.at[i]!).toISOString(),
      ]),
      filename: 'peak-demand',
    }),
    [model, starts, period.grain, curMax.ids.length],
  );
  usePublishCsv(doc.id, preset, csv);

  const state = lifecycle([devicesQ, ...[...cur.results, ...prev.results]]);
  if (state?.state === 'loading') return <EnState kind="loading" />;
  if (state?.state === 'error')
    return (
      <EnState
        kind="error"
        message={state.message}
        {...(state.retry ? { onRetry: state.retry } : {})}
      />
    );
  if (curMax.none) return <EnState kind="empty" message={curMax.note!} />;
  if (ids.length === 0) return <EnState kind="empty" message={NO_SOURCES} />;
  if (model.current.peak.every((v) => v === null))
    // with an incomer missing for part of the period, that is why (F-11)
    return <EnState kind="empty" message={curMax.note ?? 'No demand readings in this period.'} />;

  const C = readPresetColors();
  const base = C.series[2]!;
  const round = (v: number | null) => (v === null ? null : Math.round(v));
  const series = model.previous
    ? [
        {
          name: period.previous?.label ?? 'Previous',
          data: model.previous.peak.map(round),
          color: mix(base, 0.55),
        },
        { name: period.current.label, data: model.current.peak.map(round), color: base },
      ]
    : [{ name: 'Peak demand', data: model.current.peak.map(round), color: base }];
  const peak = overallPeak(model.current);
  const bound =
    curMax.ids.length > 1
      ? `Sum of the ${curMax.ids.length} meters’ peaks: an upper bound of the coincident peak.`
      : null;
  const note = [curMax.note, bound].filter(Boolean).join(' ');
  const chart = (
    <div className="chart" data-fidelity="chart">
      <PresetChart
        preset={model.previous ? 'groupedBar' : 'bar'}
        height="100%"
        // the note leaves a shorter plot on a phone: fewer steps, so that the top number is still written
        {...(note ? { option: { yAxis: { splitNumber: 3 } } } : {})}
        ariaLabel={`${doc.title}${peak ? `: highest ${fmtNumber(peak.kw, 0)} kW` : ''}${mdi ? `, contract MDI ${fmtNumber(mdi, 0)} kW` : ''}`}
        data={{
          categories: starts.map((t) => axisLabel(t, period.grain, span)),
          series,
          yName: 'kW',
          unit: 'kW',
          legend: model.previous !== null,
          ...(mdi ? { limit: { value: mdi, label: `Contract MDI ${fmtNumber(mdi, 0)} kW` } } : {}),
        }}
      />
    </div>
  );
  if (!note) return chart;
  // the note has its own room above the plot: laid over the chart it hides the top of the scale
  return (
    <div className="en-noted">
      <p className="en-note" data-testid={bound ? 'demand-bound' : undefined}>
        {note}
      </p>
      <div className="en-plot">{chart}</div>
    </div>
  );
}
