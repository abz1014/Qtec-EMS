import { z } from 'zod';
import { Pill, QualityValue, type ShapeKind } from '@/design';
import {
  useDataHealth,
  useDevices,
  useTodayEnergy,
  useTodayLabel,
  withTodayEnergy,
} from '@/shared/api/queries';
import { metersOnlineText } from '@/shared/live/metersOnline';
import { fmtNumber } from '@/shared/lib/format';
import { fmtAgo, fmtOfflineLabel } from '@/shared/lib/time';
import { meterStateOf } from '@/shared/live/meterState';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { NO_SOURCES, lifecycle, readAt } from './data';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({ maxRows: z.number().int().min(1).max(100).default(12) });
type Options = z.infer<typeof optionsSchema>;

export interface StatusRow {
  id: string;
  name: string;
  tone: ShapeKind;
  status: string;
  lastSeen: string | null;
  todayKwh: number | null;
  todayComplete: boolean;
  /** 24 h data health 0..100; null when it could not be measured. */
  healthPct: number | null;
}

export interface DeviceStatusData {
  rows: StatusRow[];
  hiddenRows: number;
  onlineCount: number;
  /** "Today (since 06:00)": the label of the energy column (the production day of the site). */
  todayLabel?: string;
}

/** Pure: join the device list, the overview snapshot and per-device data health. */
export function buildDeviceStatus(
  devices: Array<{ id: string; name: string; enabled: boolean }>,
  overview: Array<{
    id: string;
    online: boolean;
    last_seen: string | null;
    today_kwh: number | null;
    today_complete: boolean;
  }>,
  health: Array<{ id: string; pct: number | null }>,
  deviceIds: string[] | null,
  maxRows: number,
  now: Date,
): DeviceStatusData {
  const ov = new Map(overview.map((o) => [o.id, o]));
  const hp = new Map(health.filter((h) => h.pct !== null).map((h) => [h.id, h.pct as number]));
  const all = devices
    .filter((d) => d.enabled && (deviceIds === null || deviceIds.includes(d.id)))
    .map<StatusRow>((d) => {
      const o = ov.get(d.id);
      const st = meterStateOf(o?.online ?? false, o?.last_seen);
      const never = st.kind === 'never';
      return {
        id: d.id,
        name: d.name,
        tone: st.online ? 'ok' : never ? 'nd' : 'bad',
        status: st.kind === 'comm_fail' ? fmtOfflineLabel(st.since, now) : st.label,
        lastSeen: o?.last_seen ?? null,
        // a meter that never reported measures nothing
        todayKwh: never ? null : (o?.today_kwh ?? null),
        todayComplete: never ? false : (o?.today_complete ?? false),
        healthPct: hp.get(d.id) ?? null,
      };
    });
  // trouble first, so the rows that need attention are visible when the list is cut
  const rank = { bad: 0, nd: 1, warn: 2, info: 3, ok: 4 } as const;
  all.sort((a, b) => rank[a.tone] - rank[b.tone] || a.name.localeCompare(b.name));
  return {
    rows: all.slice(0, maxRows),
    hiddenRows: Math.max(0, all.length - maxRows),
    onlineCount: all.filter((r) => r.tone === 'ok').length,
  };
}

function useDeviceStatus(
  ctx: GadgetContext<Options>,
): GadgetResult<DeviceStatusData & { total: number }> {
  const devices = useDevices();
  const overview = useLiveOverview(30_000);
  const health = useDataHealth();
  const today = useTodayEnergy();
  const todayText = useTodayLabel();
  // data health is a nicety: its failure leaves the column empty instead of failing the gadget
  const state = lifecycle([devices, overview]);
  if (state) return state;
  const d = buildDeviceStatus(
    devices.data ?? [],
    withTodayEnergy(overview.data?.devices ?? [], today).map((o) => ({ ...o })),
    health.data?.devices ?? [],
    ctx.deviceIds,
    ctx.options.maxRows,
    new Date(ctx.period.now),
  );
  if (d.rows.length === 0) return { state: 'empty', reason: NO_SOURCES };
  return {
    state: 'ready',
    data: { ...d, total: d.rows.length + d.hiddenRows, todayLabel: todayText },
    updatedAt: readAt(overview),
  };
}

function View({
  data,
}: {
  data: DeviceStatusData & { total: number };
  ctx: GadgetContext<Options>;
}) {
  return (
    <div className="gx-scroll">
      <table className="gx-table">
        <thead>
          <tr>
            <th scope="col">Device</th>
            <th scope="col">Status</th>
            <th scope="col">Last seen</th>
            <th scope="col" className="num">
              {data.todayLabel ?? 'Today'}
            </th>
            <th scope="col" className="num">
              Data 24 h
            </th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">{r.name}</th>
              <td>
                <Pill tone={r.tone} shape>
                  {r.status}
                </Pill>
              </td>
              <td>{r.lastSeen ? fmtAgo(r.lastSeen) : '—'}</td>
              <td className="num">
                <QualityValue
                  value={r.todayKwh}
                  quality={r.todayKwh === null ? 2 : 0}
                  format={(v) => fmtNumber(v, v >= 100 ? 0 : 1)}
                  unit="kWh"
                />
                {r.todayKwh !== null && !r.todayComplete && (
                  <span className="gx-note-inline"> partial</span>
                )}
              </td>
              <td className="num">
                <QualityValue
                  value={r.healthPct}
                  quality={r.healthPct === null ? 4 : 0}
                  format={(v) => `${fmtNumber(v, 0)}%`}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="gx-note">
        {metersOnlineText(data.onlineCount, data.total)}
        {data.hiddenRows > 0 ? ` · +${data.hiddenRows} more not shown` : ''}
      </p>
    </div>
  );
}

export const deviceStatusGadget = defineGadget<DeviceStatusData & { total: number }, Options>({
  type: 'device_status',
  allMeters: true,
  label: 'Device status',
  description: 'Connection state, today’s energy and 24 h data health per device.',
  defaultSpan: 6,
  defaultPeriod: 'today_over_yesterday',
  defaultMeasurement: 'today_kwh',
  defaultOptions: { maxRows: 12 },
  optionsSchema,
  editFields: [{ key: 'maxRows', label: 'Rows shown', kind: 'number' }],
  live: true,
  useData: useDeviceStatus,
  View,
  unit: () => null,
  toCsv: (d) => ({
    header: [
      'Device',
      'Status',
      'Last seen',
      `${d.todayLabel ?? 'Today'} (kWh)`,
      'Data health 24 h (%)',
    ],
    rows: d.rows.map((r) => [r.name, r.status, r.lastSeen, r.todayKwh, r.healthPct]),
  }),
});
