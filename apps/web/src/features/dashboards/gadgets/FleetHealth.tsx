import { z } from 'zod';
import { DataHealthPill, QualityValue, type NoDataState } from '@/design';
import { useDataHealth, useDevices, useOverview } from '@/shared/api/queries';
import { metersOnlineText } from '@/shared/live/metersOnline';
import { fmtNumber } from '@/shared/lib/format';
import type { MeterStateKind } from '@/shared/live/meterState';
import { useMeterRows } from '@/shared/live/useMeterState';
import { NO_SOURCES, lifecycle, readAt } from './data';
import { buildDeviceStatus } from './DeviceStatus';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({ maxOffline: z.number().int().min(1).max(10).default(3) });
type Options = z.infer<typeof optionsSchema>;

/** Meters listed on the card; the rest are counted. */
const LIST_MAX = 8;

export interface FleetHealthData {
  online: number;
  total: number;
  /** Meters that are not online, worst first. */
  offline: Array<{ id: string; name: string; status: string }>;
  hiddenOffline: number;
  /** Every meter in scope with its shared state, worst first (the list the card draws). */
  meters: Array<{ id: string; name: string; kind: MeterStateKind; label: string }>;
  /** 24 h data health 0..100 over the meters in scope; null when it could not be measured. */
  healthPct: number | null;
  /** True when healthPct is null only because the meters are still collecting data (under 10 minutes). */
  healthCollecting: boolean;
  /** Set when healthPct is null because nothing has been received for over 15 minutes. */
  healthNoData: NoDataState | null;
}

/** Pure: meters online plus the 24 h data health of the same meters. */
export function buildFleetHealth(
  devices: Parameters<typeof buildDeviceStatus>[0],
  overview: Parameters<typeof buildDeviceStatus>[1],
  health:
    | {
        pct: number | null;
        devices: Array<{ id: string; pct: number | null; noData?: NoDataState }>;
        collecting?: boolean;
        noData?: NoDataState;
      }
    | undefined,
  deviceIds: string[] | null,
  maxOffline: number,
  now: Date,
): FleetHealthData {
  const s = buildDeviceStatus(devices, overview, health?.devices ?? [], deviceIds, 10_000, now);
  const down = s.rows.filter((r) => r.tone !== 'ok');
  const inScope =
    deviceIds === null ? [] : (health?.devices ?? []).filter((d) => deviceIds.includes(d.id));
  const scoped = inScope.filter((d): d is typeof d & { pct: number } => d.pct !== null);
  const healthPct =
    deviceIds === null
      ? (health?.pct ?? null)
      : scoped.length
        ? scoped.reduce((a, d) => a + d.pct, 0) / scoped.length
        : null;
  // The same rule as the API: every meter in scope has no data -> the scope has; "since" is the earliest start when
  // nobody ever reported (no percentage), else the latest last reading.
  const healthNoData: NoDataState | null =
    deviceIds === null
      ? (health?.noData ?? null)
      : inScope.length > 0 && inScope.every((d) => d.noData)
        ? inScope
            .map((d) => d.noData!)
            .reduce((a, b) =>
              (
                scoped.length === 0
                  ? Date.parse(b.since) < Date.parse(a.since)
                  : Date.parse(b.since) > Date.parse(a.since)
              )
                ? b
                : a,
            )
        : null;
  const healthCollecting =
    healthPct === null &&
    healthNoData === null &&
    (deviceIds === null
      ? health?.collecting === true
      : inScope.length > 0 && scoped.length === 0 && !inScope.some((d) => d.noData));
  return {
    online: s.onlineCount,
    total: s.rows.length,
    offline: down.slice(0, maxOffline).map((r) => ({ id: r.id, name: r.name, status: r.status })),
    hiddenOffline: Math.max(0, down.length - maxOffline),
    meters: s.rows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.tone === 'ok' ? 'online' : r.tone === 'nd' ? 'never' : 'comm_fail',
      label: r.status,
    })),
    healthPct,
    healthCollecting,
    healthNoData,
  };
}

function useFleetHealth(ctx: GadgetContext<Options>): GadgetResult<FleetHealthData> {
  const devices = useDevices();
  const overview = useOverview({ refetchMs: 30_000 });
  const health = useDataHealth();
  // the shared meter state (live stream first), the same one the header and the device pages show
  const rows = useMeterRows(30_000);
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
  if (rows) {
    const byId = new Map(rows.map((r) => [r.id, r.state]));
    const meters = d.meters.map((m) => {
      const st = byId.get(m.id);
      return st ? { ...m, kind: st.kind, label: st.label } : m;
    });
    const order = { comm_fail: 0, never: 1, online: 2 } as const;
    meters.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
    return {
      state: 'ready',
      data: { ...d, meters, online: meters.filter((m) => m.kind === 'online').length },
      updatedAt: readAt(overview),
    };
  }
  return { state: 'ready', data: d, updatedAt: readAt(overview) };
}

function View({ data, ctx }: { data: FleetHealthData; ctx: GadgetContext<Options> }) {
  return (
    <div className="gx-kpi" data-size={ctx.size}>
      <div className="gx-kpi-v">
        <QualityValue
          value={data.online}
          quality={0}
          format={(v) => metersOnlineText(v, data.total)}
        />
      </div>
      <div className="gx-mdi">
        <DataHealthPill
          ratio={data.healthPct === null ? null : data.healthPct / 100}
          collecting={data.healthCollecting}
          noData={data.healthNoData ?? undefined}
        />
      </div>
      <ul className="gx-meters" aria-label="Meters">
        {data.meters.slice(0, LIST_MAX).map((m) => (
          <li key={m.id}>
            <span className="gx-dot" data-kind={m.kind} aria-hidden="true" />
            <span className="gx-mn">{m.name}</span>
            <span className={m.kind === 'online' ? 'gx-note-inline' : 'gx-note-inline gx-mbad'}>
              {m.label}
            </span>
          </li>
        ))}
      </ul>
      {data.meters.length > LIST_MAX && (
        <p className="gx-note">+{data.meters.length - LIST_MAX} more not shown</p>
      )}
      {data.healthPct !== null && (
        <p className="gx-note">Data health {fmtNumber(data.healthPct, 1)}% over the last 24 h</p>
      )}
    </div>
  );
}

export const fleetHealthGadget = defineGadget<FleetHealthData, Options>({
  type: 'fleet_health',
  allMeters: true,
  label: 'Meters online',
  description: 'How many meters are reporting, which are not, and the 24 h data health.',
  defaultSpan: 3,
  defaultPeriod: 'last_24h',
  defaultMeasurement: 'online',
  defaultOptions: { maxOffline: 3 },
  optionsSchema,
  editFields: [],
  live: true,
  useData: useFleetHealth,
  View,
  unit: () => null,
  toCsv: (d) => ({
    header: ['Online', 'Meters', 'Data health 24 h (%)'],
    rows: [[d.online, d.total, d.healthPct]],
  }),
});
