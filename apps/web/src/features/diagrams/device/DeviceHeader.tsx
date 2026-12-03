import { Link, NavLink, useSearchParams } from 'react-router-dom';
import { Pill, QualityPill } from '@/design';
import { useActiveAlarms } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import { LiveIndicator } from '@/shared/ui';
import type { Device } from '@/shared/api/types';
import { fmtAgo, fmtSince } from '@/shared/lib/time';
import type { MeterState } from '@/shared/live/meterState';
import type { Readings } from './readings';

const KEY_TAGS = ['p_total', 'v_ln_avg', 'i_avg', 'freq'];

/** Offline is no communication; otherwise the worst quality among the headline tags (not-measured ignored). */
export function overallQuality(r: Readings, online: boolean): number {
  if (!online) return 2;
  const qs = KEY_TAGS.map((k) => r[k]?.quality).filter(
    (q): q is number => q !== undefined && q !== 4,
  );
  if (qs.includes(2)) return 2;
  if (qs.includes(3)) return 3;
  return qs.includes(1) ? 1 : 0;
}

export interface DeviceHeaderProps {
  id: string;
  device: Device | undefined;
  devices: Device[] | undefined;
  online: boolean;
  lastSeen: string | null;
  /** The shared meter state (same label as the Diagrams cards); absent until the overview has loaded. */
  state?: MeterState;
  quality: number;
  /** The device was retired (disabled) but still has a node in the hierarchy. */
  retired?: boolean;
}

function Meta({ term, value }: { term: string; value: string }) {
  return (
    <div className="flex gap-1.5">
      <dt className="text-[var(--muted)]">{term}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

/** Active alarms of this meter: a pill that opens the Active alarms list. */
function DeviceAlarmPill({ id }: { id: string }) {
  const { siteId } = useActiveSite();
  const items = useActiveAlarms(siteId).data?.items;
  if (!items) return null;
  const mine = items.filter((a) => a.deviceId === id);
  const high = mine.some((a) => a.priority === 'high');
  const tone = mine.length === 0 ? 'ok' : high ? 'bad' : 'warn';
  return (
    <Link to="/alarms/active" className="no-underline">
      <Pill tone={tone} shape>
        {mine.length === 0 ? (
          'No active alarms'
        ) : (
          <>
            <b className="num">{mine.length}</b> active alarm{mine.length === 1 ? '' : 's'}
          </>
        )}
      </Pill>
    </Link>
  );
}

export function DeviceHeader({
  id,
  device,
  devices,
  online,
  lastSeen,
  state,
  quality,
  retired = false,
}: DeviceHeaderProps) {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  const suffix = tab ? `?tab=${encodeURIComponent(tab)}` : '';
  return (
    <header className="q-panel p-4">
      <nav aria-label="Breadcrumb" className="text-xs text-[var(--muted)]">
        <Link to="/diagrams" className="hover:underline">
          Diagrams
        </Link>
        <span aria-hidden="true"> › </span>
        <span aria-current="page">{device?.name ?? id}</span>
      </nav>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="truncate text-2xl font-semibold">{device?.name ?? id}</h1>
            {retired && (
              <Pill tone="warn" shape>
                Retired
              </Pill>
            )}
          </div>
          <dl className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <Meta term="Meter ID" value={id} />
            {device && <Meta term="Modbus unit" value={String(device.unit_id)} />}
            {device && <Meta term="Gateway" value={device.connection} />}
            {device && <Meta term="Template" value={device.template} />}
          </dl>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="status" className="flex items-center gap-2">
            <QualityPill quality={quality} />
            <Pill tone={online ? 'ok' : 'bad'} shape>
              {online ? 'Online' : 'Offline'}
            </Pill>
            <span
              className="text-xs text-[var(--muted)]"
              title={state?.since ?? lastSeen ?? undefined}
            >
              {!online && state
                ? state.label
                : lastSeen
                  ? online
                    ? `updated ${fmtAgo(lastSeen)}`
                    : `Comm fail since ${fmtSince(state?.since ?? lastSeen)}`
                  : online
                    ? 'online'
                    : 'Never connected'}
            </span>
          </div>
          <DeviceAlarmPill id={id} />
          <LiveIndicator />
        </div>
      </div>
      {devices && devices.length > 1 && (
        <nav aria-label="Switch meter" className="-mx-1 mt-3 overflow-x-auto px-1 pb-1">
          <ul className="flex gap-2">
            {devices.map((d) => (
              <li key={d.id}>
                <NavLink
                  to={`/diagrams/devices/${encodeURIComponent(d.id)}${suffix}`}
                  className={({ isActive }) => `q-pill whitespace-nowrap ${isActive ? 'info' : ''}`}
                >
                  {d.name}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  );
}
