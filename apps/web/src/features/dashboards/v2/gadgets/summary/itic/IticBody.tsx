import { useEffect, useMemo } from 'react';
import { toSiteIso } from '@qtech-ems/contracts';
import { PresetChart } from '@/design/charts/presets';
import { useAlarmHistory, useDevices } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import type { V2GadgetProps } from '../../registry';
import { SumState, usePublishCsv, useResolvedPeriod } from '../shared';
import { eventDurationS, eventMagnitudePct, toIticPoints, type VoltageEvent } from './model';
import '../summary.css';

/** Most pages read for one period (50 events each): a safety stop, not a limit anyone reaches. */
const MAX_PAGES = 20;

/** Recent voltage events on the ITIC / CBEMA envelope. */
export function IticBody({ doc, period: preset, sources }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const { siteId, isLoading: siteLoading } = useActiveSite();
  const devices = useDevices();
  const history = useAlarmHistory(
    {
      ...(siteId ? { siteId } : {}),
      kind: 'voltage_ln',
      from: toSiteIso(period.current.from),
      to: toSiteIso(period.current.to),
    },
    { staleTime: 5 * 60_000 },
  );
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = history;
  const pages = history.data?.pages.length ?? 0;
  useEffect(() => {
    // cancelRefetch off: the card and its Maximize copy share this query, and a second call must not abort the first.
    if (hasNextPage && !isFetchingNextPage && pages < MAX_PAGES)
      void fetchNextPage({ cancelRefetch: false });
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, pages]);

  const names = useMemo(
    () => new Map((devices.data ?? []).map((d) => [d.id, d.name])),
    [devices.data],
  );
  // Retired meters never count anywhere: the same rule as resolveSources, through the shared hierarchy index.
  const hierarchy = useHierarchy();
  const retiredIds = useMemo(
    () => (hierarchy.data ? indexHierarchy(hierarchy.data).retiredDeviceIds : new Set<string>()),
    [hierarchy.data],
  );
  const events = useMemo<VoltageEvent[]>(() => {
    const all = (history.data?.pages ?? []).flatMap((p) => p.items) as VoltageEvent[];
    // No sources in the document = every meter's events (the mockup lists them all); otherwise the chosen meters.
    // With no sources every meter's events are kept, minus the retired ones.
    const scope = doc.sources.length > 0 && sources.deviceIds ? new Set(sources.deviceIds) : null;
    return all.filter(
      (a) =>
        Date.parse(a.startedAt) >= period.current.from &&
        Date.parse(a.startedAt) < period.current.to &&
        (a.deviceId === null ||
          ((scope === null || scope.has(a.deviceId)) && !retiredIds.has(a.deviceId))),
    );
  }, [history.data, doc.sources.length, sources.deviceIds, retiredIds, period]);
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? id) : 'Site');
  const points = useMemo(
    () => toIticPoints(events, period.current.from, period.current.to, nameOf),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, period, names],
  );
  const csv = useMemo(
    () => ({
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
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, names],
  );
  usePublishCsv(doc.id, preset, csv);

  const chartData = useMemo(() => ({ points }), [points]);

  if (history.isError)
    return (
      <SumState
        kind="error"
        message={history.error instanceof Error ? history.error.message : 'Request failed'}
        onRetry={() => void history.refetch()}
      />
    );
  if (!siteId && !siteLoading) return <SumState kind="empty" message="No site selected." />;
  if (siteLoading || devices.isPending || hierarchy.isPending || history.isPending)
    return <SumState kind="loading" />;
  const truncated = history.hasNextPage && pages >= MAX_PAGES;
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
      {truncated && (
        <div className="sum-itic-note" style={{ bottom: 14 }}>
          Showing latest {MAX_PAGES * 50} events
        </div>
      )}
      <div className="sum-itic-note">
        ITIC / CBEMA envelope. Events shorter than the 5 s poll need a PQ-capable meter.
      </div>
    </>
  );
}
