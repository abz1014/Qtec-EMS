import { useMemo } from 'react';
import { NO_SOURCES } from '@/features/dashboards/gadgets/data';
import { useSiteSettings } from '@/shared/api/queries';
import { readPresetColors } from '@/design/charts/presets';
import { fmtNumber } from '@/shared/lib/format';
import { useActiveSite } from '@/shared/site';
import type { V2GadgetProps } from '../registry';
import { Fill } from './chart';
import { DAY, buildProfile, profileAxisMax } from './model';
import {
  OpsState,
  foldState,
  usePublishCsv,
  useResolvedPeriod,
  useSiteHierarchy,
  useTrendBatch,
} from './shared';
import './operations.css';

/** Points per meter; a meter the API could not read voids the sum (a partial sum would read as a lower load). */
const pointsOf = (
  series: { error?: string; points: Parameters<typeof buildProfile>[0][number][number][] }[],
) => (series.some((x) => x.error) ? [] : series.map((x) => x.points));

/**
 * 24 h load profile: hourly average load, hourly peak and the previous day, against the contract MDI.
 * Reads the active power of the meters the sources resolve to (empty selection = the site total).
 */
export function LoadProfileBody({ doc, period: preset, sources }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'today');
  const hier = useSiteHierarchy();
  const { siteId } = useActiveSite();
  const settings = useSiteSettings(siteId);
  const ids = useMemo(() => sources.deviceIds ?? [], [sources.deviceIds]);
  const from = period.current.from;
  const reqs = ids.map((deviceId) => ({ deviceId, tagKey: 'p_total' }));
  const to = Math.min(period.now, period.current.to);
  const cur = useTrendBatch(reqs, ids.length ? { from, to } : null, {
    maxPoints: 1500,
    refetchMs: 60_000,
  });
  const prev = useTrendBatch(reqs, ids.length ? { from: from - DAY, to: to - DAY } : null, {
    maxPoints: 1500,
  });
  const mdi = settings.data?.contractMdiKw ?? null;
  const model = useMemo(
    () =>
      cur.data && prev.data
        ? buildProfile(pointsOf(cur.data.series), pointsOf(prev.data.series), from, mdi)
        : null,
    [cur.data, prev.data, from, mdi],
  );
  usePublishCsv(
    doc.id,
    preset,
    model
      ? {
          headers: [
            'Hour',
            'Average load (kW)',
            'Peak demand (kW)',
            'Previous day (kW)',
            'Contract MDI (kW)',
          ],
          rows: model.labels.map((l, i) => [
            l,
            model.load[i] === null ? '' : Math.round(model.load[i]!),
            model.peak[i] === null ? '' : Math.round(model.peak[i]!),
            model.previous[i] === null ? '' : Math.round(model.previous[i]!),
            mdi ?? '',
          ]),
          filename: 'load-profile',
        }
      : null,
  );

  if (hier.query.isError)
    return (
      <OpsState
        kind="error"
        message="The site hierarchy could not be loaded."
        onRetry={() => void hier.query.refetch()}
      />
    );
  if (hier.query.isPending) return <OpsState kind="loading" />;
  if (ids.length === 0) return <OpsState kind="empty" message={NO_SOURCES} />;
  const state = foldState([settings, cur, prev]);
  if (state?.kind === 'error')
    return <OpsState kind="error" message={state.message} onRetry={state.retry} />;
  if (state?.kind === 'loading' || !model) return <OpsState kind="loading" />;
  if (model.load.every((v) => v === null))
    return <OpsState kind="empty" message="No good readings for this period." />;

  const C = readPresetColors();
  return (
    <div className="op-chart">
      <Fill
        preset="line"
        ariaLabel="24 hour load profile"
        data={{
          categories: model.labels,
          yName: 'kW',
          unit: 'kW',
          ...(mdi ? { limit: { value: mdi, label: `Contract MDI ${fmtNumber(mdi, 0)} kW` } } : {}),
          yAxis: { max: profileAxisMax(model.top) },
          series: [
            { name: 'Average load', data: model.load, area: true, color: C.brand },
            { name: 'Peak demand (hourly max)', data: model.peak, color: C.med },
            { name: 'Previous day', data: model.previous, dashed: true, color: C.series[3]! },
          ],
        }}
      />
    </div>
  );
}
