import { Link, NavLink } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Card, LiveIndicator, StatusDot } from '@/shared/ui';
import type { Device } from '@/shared/api/types';
import { fmtAgo, fmtSince } from '@/shared/lib/time';

export interface MeterHeaderProps {
  id: string;
  device: Device | undefined;
  devices: Device[] | undefined;
  online: boolean;
  lastSeen: string | null;
}

export function MeterHeader({ id, device, devices, online, lastSeen }: MeterHeaderProps) {
  return (
    <Card as="header" className="p-5">
      <Link
        to="/dashboards"
        className="inline-flex items-center gap-1.5 text-xs text-dim hover:text-ink"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Dashboards
      </Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div className="min-w-0">
          <h1 className="truncate font-display text-3xl font-semibold">{device?.name ?? id}</h1>
          <dl className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-sm text-dim">
            <Meta term="Meter ID" value={id} />
            {device && <Meta term="Modbus unit" value={String(device.unit_id)} />}
            {device && <Meta term="Gateway" value={device.connection} />}
            {device && <Meta term="Template" value={device.template} />}
          </dl>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div
            role="status"
            className="flex items-center gap-2 rounded-full border border-line/40 bg-surface/50 px-3 py-1.5 text-sm"
          >
            <StatusDot
              tone={online ? 'good' : 'bad'}
              pulse={online}
              label={online ? 'Online' : 'Offline'}
            />
            <span className="font-medium">{online ? 'Online' : 'Offline'}</span>
            <span className="text-xs text-dim" title={lastSeen ?? undefined}>
              {lastSeen
                ? online
                  ? `updated ${fmtAgo(lastSeen)}`
                  : `last seen ${fmtSince(lastSeen)}`
                : 'never connected'}
            </span>
          </div>
          <LiveIndicator />
        </div>
      </div>

      {devices && devices.length > 1 && (
        <nav aria-label="Switch meter" className="-mx-1 mt-4 overflow-x-auto px-1 pb-1">
          <ul className="flex gap-2">
            {devices.map((d) => (
              <li key={d.id}>
                <NavLink
                  to={`/diagrams/devices/${encodeURIComponent(d.id)}`}
                  className={({ isActive }) =>
                    `block whitespace-nowrap rounded-full border px-3 py-1 text-sm transition-colors ${
                      isActive
                        ? 'border-power/60 bg-power/10 text-ink'
                        : 'border-line/40 text-dim hover:border-line hover:text-ink'
                    }`
                  }
                >
                  {d.name}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </Card>
  );
}

function Meta({ term, value }: { term: string; value: string }) {
  return (
    <div className="flex gap-1.5">
      <dt>{term}</dt>
      <dd className="font-medium text-ink">{value}</dd>
    </div>
  );
}
