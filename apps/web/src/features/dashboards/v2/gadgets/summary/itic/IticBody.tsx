import { useEffect, useMemo } from 'react';
import { toSiteIso } from '@qtech-ems/contracts';
import { PresetChart } from '@/design/charts/presets';
import { useAlarmHistory, useDevices } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import type { V2GadgetProps } from '../../registry';
import { SumState, usePublishCsv, useResolvedPeriod } from '../shared';
import { eventDurationS, eventMagnitudePct, toIticPoints, type VoltageEvent } from './model';
import '../summary.css';

/** Most pages read for one period (50 events each): a safety stop, not a limit anyone reaches. */
const MAX_PAGES = 20;

/** Recent voltage events on the ITIC / CBEMA envelope. */
export function IticBody({ doc, period: preset, sources }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const { siteId } = useActiveSite();
  const devices = useDevices();
  const history = useAlarmHistory({
    ...(siteId ? { siteId } : {}),
    kind: 'voltage_ln',
    from: toSiteIso(period.current.from),
  });
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = history;
  const pages = history.data?.pages.length ?? 0;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && pages < MAX_PAGES) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, pages]);

  const names = useMemo(
    () => new Map((devices.data ?? []).map((d) => [d.id, d.name])),
    [devices.data],
  );
  const events = useMemo<VoltageEvent[]>(() => {
    const all = (history.data?.pages ?? []).flatMap((p) => p.items) as VoltageEvent[];
    // No sources in the document = every meter's events (the mockup lists them all); otherwise the chosen meters.
    const scope = doc.sources.length > 0 && sources.deviceIds ? new Set(sources.deviceIds) : null;
    return all.filter(
      (a) =>
        Date.parse(a.startedAt) >= period.current.from &&
        Date.parse(a.startedAt) < period.current.to &&
        (scope === null || (a.deviceId !== null && scope.has(a.deviceId))),
    );
  }, [history.data, doc.sources.length, sources.deviceIds, period]);
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? id) : 'Site');
  const points = useMemo(
    () => toIticPoints(events, period.current.from, period.current.to, nameOf),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, period, names],
  );
  usePublishCsv(doc.id, preset, {
    headers: ['Time', 'Meter', 'Duration (s)', 'Magnitude (% nominal)', 'Priority'],
    rows: events.map((a) => {
      const pct = eventMagnitudePct(a);
      return [
        a.startedAt,
        nameOf(a.deviceId),
        eventDurationS(a),
        pct === null ? '' : +pct.toFixed(1),
        a.priority,
      ];
    }),
    filename: 'voltage-events',
  });

  const chartData = useMemo(() => ({ points }), [points]);

  if (history.isError)
    return (
      <SumState
        kind="error"
        message={history.error instanceof Error ? history.error.message : 'Request failed'}
        onRetry={() => void history.refetch()}
      />
    );
  if (history.isPending) return <SumState kind="loading" />;
  return (
    <>
      <div className="chart" data-fidelity="chart" style={{ height: 'calc(100% - 16px)' }}>
        <PresetChart
          preset="scatterItic"
          height="100%"
          ariaLabel={`${doc.title}: ${points.length} voltage events on the ITIC envelope`}
          data={chartData}
        />
      </div>
      <div className="sum-itic-note">
        ITIC / CBEMA envelope. Events shorter than the 5 s poll need a PQ-capable meter.
      </div>
    </>
  );
}
