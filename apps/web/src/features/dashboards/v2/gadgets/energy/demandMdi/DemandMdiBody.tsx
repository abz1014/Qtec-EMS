import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { toSiteIso } from '@qtech-ems/contracts';
import { PresetChart, readPresetColors } from '@/design/charts/presets';
import { NO_SOURCES, lifecycle, useSourceDevices } from '@/features/dashboards/gadgets/data';
import type { GadgetContext } from '@/features/dashboards/gadgets/types';
import { api } from '@/shared/api/client';
import { useSiteSettings } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { fmtNumber } from '@/shared/lib/format';
import type { V2GadgetProps } from '../../registry';
import {
  EnState,
  axisLabel,
  csvLabel,
  mix,
  roundOrBlank,
  usePublishCsv,
  useResolvedPeriod,
} from '../shared';
import { axisOf, overallPeak, peakPerBucket } from './model';

const MEASUREMENT = 'p_total';
const MAX_POINTS = 5000;

/** One trend per meter over a range; a range of null reads nothing. */
function useRangeTrends(ids: string[], range: { from: number; to: number } | null, now: number) {
  const from = range ? toSiteIso(range.from) : null;
  const to = range ? toSiteIso(Math.min(range.to, now)) : null;
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: ['v2-demand-trend', id, from, to] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(id, MEASUREMENT, { from: from!, to: to!, maxPoints: MAX_POINTS }, signal),
      enabled: from !== null,
      refetchInterval: 60_000,
    })),
  });
}

/** Peak demand per day (or month) with the contract MDI as a limit line (mockup `bar` / `groupedBar` + `limit`). */
export function DemandMdiBody({ doc, period: preset, sources }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const now = period.now;
  const { query: devicesQ, devices } = useSourceDevices({
    deviceIds: sources.deviceIds,
  } as GadgetContext);
  const ids = useMemo(() => devices.map((d) => d.id), [devices]);
  const h = useHierarchy();
  const settings = useSiteSettings(h.data?.siteId);
  const mdi = settings.data?.contractMdiKw ?? null;

  const cur = useRangeTrends(ids, period.current, now);
  const prev = useRangeTrends(ids, period.previous, now);
  const starts = useMemo(() => axisOf(period.current, period.grain), [period]);
  const model = useMemo(() => {
    const curT = cur.flatMap((r) => (r.data ? [r.data] : []));
    const prevT = prev.flatMap((r) => (r.data ? [r.data] : []));
    const current = peakPerBucket(starts, period.grain, curT, ids.length);
    const previous = period.previous
      ? peakPerBucket(
          axisOf(period.previous, period.grain, starts.length),
          period.grain,
          prevT,
          ids.length,
        )
      : null;
    return { current, previous };
  }, [cur, prev, starts, period, ids.length]);

  const span = period.current.to - period.current.from;
  const unit = 'kW';
  const label = (i: number) => axisLabel(starts[i]!, period.grain, span);
  usePublishCsv(doc.id, preset, {
    headers: model.previous
      ? ['Period', 'Previous peak (kW)', 'Peak demand (kW)', 'At']
      : ['Period', 'Peak demand (kW)', 'At'],
    rows: starts.map((t, i) => [
      csvLabel(t, period.grain),
      ...(model.previous ? [roundOrBlank(model.previous.peak[i])] : []),
      roundOrBlank(model.current.peak[i]),
      model.current.at[i] == null ? '' : new Date(model.current.at[i]!).toISOString(),
    ]),
    filename: 'peak-demand',
  });

  const state = lifecycle([
    devicesQ,
    ...(ids.length ? [...cur, ...(period.previous ? prev : [])] : []),
  ]);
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
  if (model.current.peak.every((v) => v === null))
    return <EnState kind="empty" message="No demand readings in this period." />;

  const C = readPresetColors();
  const base = C.series[2]!;
  const curLabel = period.current.label;
  const series = model.previous
    ? [
        {
          name: period.previous?.label ?? 'Previous',
          data: model.previous.peak.map(round),
          color: mix(base, 0.55),
        },
        { name: curLabel, data: model.current.peak.map(round), color: base },
      ]
    : [{ name: 'Peak demand', data: model.current.peak.map(round), color: base }];
  const peak = overallPeak(model.current);
  return (
    <div className="chart" data-fidelity="chart">
      <PresetChart
        preset={model.previous ? 'groupedBar' : 'bar'}
        height="100%"
        ariaLabel={`${doc.title}${peak ? `: highest ${fmtNumber(peak.kw, 0)} kW` : ''}${mdi ? `, contract MDI ${fmtNumber(mdi, 0)} kW` : ''}`}
        data={{
          categories: starts.map((_, i) => label(i)),
          series,
          yName: unit,
          unit,
          legend: model.previous !== null,
          ...(mdi ? { limit: { value: mdi, label: `Contract MDI ${fmtNumber(mdi, 0)} kW` } } : {}),
        }}
      />
    </div>
  );
}

const round = (v: number | null) => (v === null ? null : Math.round(v));
