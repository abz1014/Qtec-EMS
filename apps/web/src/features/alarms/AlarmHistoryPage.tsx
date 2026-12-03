import { useMemo, useState } from 'react';
import { Loader } from 'lucide-react';
import { Button, EmptyState, Panel, Select, Skeleton } from '@/design';
import { useAlarmHistory, useDevices } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import { AlarmRow } from './AlarmRow';
import { PRIORITY_META, PRIORITY_ORDER } from './model';
import { useNow } from './useNow';
import './alarms.css';

function Chip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
        on
          ? 'border-[var(--line-solid)] bg-head text-ink'
          : 'border-[var(--hairline)] bg-transparent text-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

const DAY = 86_400_000;
const PERIODS = [
  { key: 'all', label: 'All time', ms: 0 },
  { key: '24h', label: 'Last 24 h', ms: DAY },
  { key: '7d', label: 'Last 7 days', ms: 7 * DAY },
  { key: '30d', label: 'Last 30 days', ms: 30 * DAY },
] as const;

export function AlarmHistoryPage() {
  const { siteId } = useActiveSite();
  const devices = useDevices();
  const now = useNow(30_000);
  const [priority, setPriority] = useState('');
  const [state, setState] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [period, setPeriod] = useState<(typeof PERIODS)[number]['key']>('all');
  const ms = PERIODS.find((p) => p.key === period)?.ms ?? 0;
  // the lower bound is rounded to the minute so the query key does not change on every render
  const from = ms ? new Date(Math.floor((now - ms) / 60_000) * 60_000).toISOString() : undefined;
  const q = useAlarmHistory(
    {
      siteId,
      priority: priority || undefined,
      state: state || undefined,
      deviceId: deviceId || undefined,
      from,
    },
    { refetchMs: 15_000 },
  );
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const names = useMemo(
    () => new Map((devices.data ?? []).map((d) => [d.id, d.name])),
    [devices.data],
  );
  const filtered = !!priority || !!state || !!deviceId || period !== 'all';

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Alarm history</h1>
        <p className="mt-1 text-sm text-muted">
          Every alarm that was raised, newest first, with when it cleared and who acknowledged it.
          Times are Asia/Karachi.
        </p>
      </header>

      <Panel aria-label="Filters">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div role="group" aria-label="Priority" className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs font-semibold text-muted">Priority</span>
            <Chip on={priority === ''} onClick={() => setPriority('')}>
              All
            </Chip>
            {PRIORITY_ORDER.map((p) => (
              <Chip key={p} on={priority === p} onClick={() => setPriority(p)}>
                {PRIORITY_META[p].label}
              </Chip>
            ))}
          </div>
          <div role="group" aria-label="State" className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs font-semibold text-muted">State</span>
            {[
              ['', 'All'],
              ['active', 'Active'],
              ['cleared', 'Cleared'],
            ].map(([v, l]) => (
              <Chip key={v} on={state === v} onClick={() => setState(v!)}>
                {l}
              </Chip>
            ))}
          </div>
          <div role="group" aria-label="Period" className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs font-semibold text-muted">Period</span>
            {PERIODS.map((p) => (
              <Chip key={p.key} on={period === p.key} onClick={() => setPeriod(p.key)}>
                {p.label}
              </Chip>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-muted">
            Meter
            <Select
              className="q-input-sm"
              value={deviceId}
              onChange={(e) => setDeviceId(e.target.value)}
              aria-label="Meter"
            >
              <option value="">All meters</option>
              {(devices.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </label>
          {filtered && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setPriority('');
                setState('');
                setDeviceId('');
                setPeriod('all');
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      </Panel>

      {q.isPending ? (
        <div role="status" aria-label="Loading alarm history">
          <Skeleton height={200} />
        </div>
      ) : q.isError && items.length === 0 ? (
        <div role="alert">
          <EmptyState
            title="Can't load the alarm history"
            description={`${q.error.message}.`}
            action={<Button onClick={() => void q.refetch()}>Try again</Button>}
          />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title={filtered ? 'No alarms match these filters' : 'No alarms recorded yet'}
          description={
            filtered
              ? 'Try another priority, meter or period, or clear the filters.'
              : 'Alarms are listed here once a limit has been crossed.'
          }
        />
      ) : (
        <>
          <ul className="q-alarm-list" aria-label="Alarm history">
            {items.map((a) => (
              <AlarmRow
                key={a.id}
                alarm={a}
                deviceName={a.deviceId ? (names.get(a.deviceId) ?? a.deviceId) : 'Whole site'}
                now={now}
              />
            ))}
          </ul>
          <div className="flex justify-center">
            {q.hasNextPage ? (
              <Button onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                {q.isFetchingNextPage && (
                  <Loader size={14} className="animate-spin" aria-hidden="true" />
                )}
                {q.isFetchingNextPage ? 'Loading…' : 'Load older alarms'}
              </Button>
            ) : (
              <p className="text-xs text-muted">That's every alarm for this selection.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
