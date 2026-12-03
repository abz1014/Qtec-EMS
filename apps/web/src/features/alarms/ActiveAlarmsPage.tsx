import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, EmptyState, Pill, Skeleton } from '@/design';
import { useActiveAlarms, useDevices } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import { AlarmRow } from './AlarmRow';
import { MockFaultPanel } from './MockFaultPanel';
import { PRIORITY_META, PRIORITY_ORDER } from './model';
import { useNow } from './useNow';
import './alarms.css';

export function ActiveAlarmsPage() {
  const { siteId, isLoading: siteLoading } = useActiveSite();
  const q = useActiveAlarms(siteId);
  const devices = useDevices();
  const now = useNow(10_000);
  const names = useMemo(
    () => new Map((devices.data ?? []).map((d) => [d.id, d.name])),
    [devices.data],
  );
  const [params] = useSearchParams();
  const deviceFilter = params.get('deviceId');
  const items = useMemo(
    () =>
      (q.data?.items ?? [])
        .filter((a) => !deviceFilter || a.deviceId === deviceFilter)
        .sort(
          (a, b) =>
            PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority) ||
            b.startedAt.localeCompare(a.startedAt),
        ),
    [q.data, deviceFilter],
  );
  const counts = q.data?.counts;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Active alarms</h1>
          <p className="mt-1 text-sm text-muted">
            Limits that are crossed right now, most urgent first. Times are Asia/Karachi. Limits are
            set in{' '}
            <Link to="/setup/alarms" className="underline">
              Setup › Alarm rules
            </Link>
            .
          </p>
        </div>
        {counts && (
          <ul className="flex flex-wrap items-center gap-2" aria-label="Active alarms by priority">
            {PRIORITY_ORDER.map((p) => (
              <li key={p}>
                <Pill tone={counts[p] > 0 ? PRIORITY_META[p].tone : 'nd'} shape>
                  {PRIORITY_META[p].label} <b className="num">{counts[p]}</b>
                </Pill>
              </li>
            ))}
            <li>
              <Pill tone={counts.unacknowledged > 0 ? 'warn' : 'ok'} shape>
                Not acknowledged <b className="num">{counts.unacknowledged}</b>
              </Pill>
            </li>
          </ul>
        )}
      </header>

      {deviceFilter && (
        <p
          className="m-0 flex flex-wrap items-center gap-2 text-sm"
          data-testid="alarm-device-filter"
        >
          <span>
            Showing alarms for <b>{names.get(deviceFilter) ?? deviceFilter}</b>.
          </span>
          <Link to="/alarms/active" className="underline">
            Show all
          </Link>
        </p>
      )}

      {siteLoading || q.isPending ? (
        <div role="status" aria-label="Loading alarms">
          <Skeleton height={200} />
        </div>
      ) : q.isError && !q.data ? (
        <div role="alert">
          <EmptyState
            title="Can't load alarms"
            description={`${q.error.message}.`}
            action={<Button onClick={() => void q.refetch()}>Try again</Button>}
          />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="No active alarms"
          description={
            deviceFilter
              ? 'This meter is inside its limits.'
              : 'Every meter is inside its limits. New alarms appear here within seconds.'
          }
        />
      ) : (
        <ul className="q-alarm-list" aria-label="Active alarms">
          {items.map((a) => (
            <AlarmRow
              key={a.id}
              alarm={a}
              deviceName={a.deviceId ? (names.get(a.deviceId) ?? a.deviceId) : 'Whole site'}
              now={now}
            />
          ))}
        </ul>
      )}

      {import.meta.env.VITE_MOCK === '1' && <MockFaultPanel />}
    </div>
  );
}
