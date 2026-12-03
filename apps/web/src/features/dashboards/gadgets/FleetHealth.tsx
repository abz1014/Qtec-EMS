import { z } from 'zod';
import { DataHealthPill, Pill, QualityValue } from '@/design';
import { useDataHealth, useDevices, useOverview } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { NO_SOURCES, lifecycle } from './data';
import { buildDeviceStatus } from './DeviceStatus';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({ maxOffline: z.number().int().min(1).max(10).default(3) });
type Options = z.infer<typeof optionsSchema>;

export interface FleetHealthData {
  online: number;
  total: number;
  /** Meters that are not online, worst first. */
  offline: Array<{ id: string; name: string; status: string }>;
  hiddenOffline: number;
  /** 24 h data health 0..100 over the meters in scope; null when it could not be measured. */
  healthPct: number | null;
}

/** Pure: meters online plus the 24 h data health of the same meters. */
export function buildFleetHealth(
  devices: Parameters<typeof buildDeviceStatus>[0],
  overview: Parameters<typeof buildDeviceStatus>[1],
  health: { pct: number | null; devices: Array<{ id: string; pct: number }> } | undefined,
  deviceIds: string[] | null,
  maxOffline: number,
  now: Date,
): FleetHealthData {
  const s = buildDeviceStatus(devices, overview, health?.devices ?? [], deviceIds, 10_000, now);
  const down = s.rows.filter((r) => r.tone !== 'ok');
  let healthPct: number | null = null;
  if (deviceIds === null) healthPct = health?.pct ?? null;
  else {
    const scoped = (health?.devices ?? []).filter((d) => deviceIds.includes(d.id));
    healthPct = scoped.length ? scoped.reduce((a, d) => a + d.pct, 0) / scoped.length : null;
  }
  return {
    online: s.onlineCount,
    total: s.rows.length,
    offline: down.slice(0, maxOffline).map((r) => ({ id: r.id, name: r.name, status: r.status })),
    hiddenOffline: Math.max(0, down.length - maxOffline),
    healthPct,
  };
}

function useFleetHealth(ctx: GadgetContext<Options>): GadgetResult<FleetHealthData> {
  const devices = useDevices();
  const overview = useOverview({ refetchMs: 30_000 });
  const health = useDataHealth();
  // data health is a nicety: its failure leaves it as "unknown" instead of failing the gadget
  const state = lifecycle([devices, overview]);
  if (state) return state;
  const d = buildFleetHealth(
    devices.data ?? [],
    (overview.data?.devices ?? []).map((o) => ({ ...o })),
    health.data,
    ctx.deviceIds,
    ctx.options.maxOffline,
    new Date(ctx.period.now),
  );
  if (d.total === 0) return { state: 'empty', reason: NO_SOURCES };
  return { state: 'ready', data: d };
}

function View({ data, ctx }: { data: FleetHealthData; ctx: GadgetContext<Options> }) {
  return (
    <div className="gx-kpi" data-size={ctx.size}>
      <div className="gx-kpi-v">
        <QualityValue
          value={data.online}
          quality={0}
          format={(v) => `${v} of ${data.total}`}
          unit="online"
        />
      </div>
      <div className="gx-mdi">
        <DataHealthPill ratio={data.healthPct === null ? null : data.healthPct / 100} />
      </div>
      {data.offline.length > 0 && (
        <ul className="gx-events">
          {data.offline.map((o) => (
            <li key={o.id}>
              <Pill tone="bad" shape>
                {o.status}
              </Pill>
              <span className="gx-ev-t">{o.name}</span>
            </li>
          ))}
        </ul>
      )}
      {data.hiddenOffline > 0 && <p className="gx-note">+{data.hiddenOffline} more not shown</p>}
      {data.offline.length === 0 && <p className="gx-note">Every meter is reporting.</p>}
      {data.healthPct !== null && (
        <p className="gx-note">Data health {fmtNumber(data.healthPct, 1)}% over the last 24 h</p>
      )}
    </div>
  );
}

export const fleetHealthGadget = defineGadget<FleetHealthData, Options>({
  type: 'fleet_health',
  label: 'Meters online',
  description: 'How many meters are reporting, which are not, and the 24 h data health.',
  defaultSpan: 3,
  defaultPeriod: 'last_24h',
  defaultMeasurement: 'online',
  defaultOptions: { maxOffline: 3 },
  optionsSchema,
  editFields: [{ key: 'maxOffline', label: 'Offline meters listed', kind: 'number' }],
  live: true,
  useData: useFleetHealth,
  View,
  unit: () => null,
  toCsv: (d) => ({
    header: ['Online', 'Meters', 'Data health 24 h (%)'],
    rows: [[d.online, d.total, d.healthPct]],
  }),
});
