import { z } from 'zod';
import { Shape, type ShapeKind } from '@/design';
import { kindMeta, flattenPages, isHousekeeping, type Severity } from '@/features/events/model';
import { useDevices, useEvents } from '@/shared/api/queries';
import type { EventItem } from '@/shared/api/types';
import { fmtAgo, fmtSince } from '@/shared/lib/time';
import { NO_SOURCES, lifecycle, readAt } from './data';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({ limit: z.number().int().min(1).max(50).default(8) });
type Options = z.infer<typeof optionsSchema>;

export interface EventRow {
  id: string;
  time: string;
  label: string;
  severity: Severity;
  device: string | null;
  hint: string;
}

export interface RecentEventsData {
  rows: EventRow[];
}

const SHAPE: Record<Severity, ShapeKind> = {
  bad: 'bad',
  warn: 'warn',
  good: 'ok',
  info: 'info',
  idle: 'nd',
};

/** Pure: newest first, limited to the gadget's devices (all when null), named from the device list. */
export function buildRecentEvents(
  items: EventItem[],
  names: Map<string, string>,
  deviceIds: string[] | null,
  limit: number,
): RecentEventsData {
  const rows = items
    .filter((e) => !isHousekeeping(e))
    .filter((e) => deviceIds === null || e.deviceId === null || deviceIds.includes(e.deviceId))
    .slice(0, limit)
    .map((e) => {
      const m = kindMeta(e.kind, e.detail);
      return {
        id: e.id,
        time: e.time,
        label: m.label,
        severity: m.severity,
        device: e.deviceId ? (names.get(e.deviceId) ?? e.deviceId) : null,
        hint: m.hint,
      };
    });
  return { rows };
}

function useRecentEvents(ctx: GadgetContext<Options>): GadgetResult<RecentEventsData> {
  const devices = useDevices();
  const single = ctx.deviceIds?.length === 1 ? ctx.deviceIds[0] : undefined;
  const q = useEvents(
    { deviceId: single },
    // some events are filtered out client-side, so ask for a few more than it shows
    {
      // the hidden housekeeping events must not crowd the real ones out of the page
      pageSize: Math.max(50, ctx.options.limit),
      refetchMs: 30_000,
    },
  );
  if (ctx.deviceIds !== null && ctx.deviceIds.length === 0)
    return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([devices, q]);
  if (state) return state;
  const names = new Map((devices.data ?? []).map((d) => [d.id, d.name]));
  const data = buildRecentEvents(
    flattenPages(q.data?.pages),
    names,
    ctx.deviceIds,
    ctx.options.limit,
  );
  if (data.rows.length === 0) return { state: 'empty', reason: 'No events recorded yet.' };
  return { state: 'ready', data, updatedAt: readAt(q) };
}

function View({ data }: { data: RecentEventsData; ctx: GadgetContext<Options> }) {
  return (
    <ul className="gx-events">
      {data.rows.map((r) => (
        <li key={r.id} title={r.hint}>
          <Shape kind={SHAPE[r.severity]} />
          <span className="gx-ev-t">
            {r.label}
            {r.device && <span className="gx-ev-d"> · {r.device}</span>}
          </span>
          <time dateTime={r.time} title={fmtSince(r.time)} className="gx-ev-w">
            {fmtAgo(r.time)}
          </time>
        </li>
      ))}
    </ul>
  );
}

export const recentEventsGadget = defineGadget<RecentEventsData, Options>({
  type: 'recent_events',
  allMeters: true,
  label: 'Recent events',
  description: 'The latest communication and system events.',
  defaultSpan: 4,
  defaultPeriod: 'last_24h',
  defaultMeasurement: 'events',
  defaultOptions: { limit: 8 },
  optionsSchema,
  editFields: [{ key: 'limit', label: 'Events shown', kind: 'number' }],
  live: true,
  useData: useRecentEvents,
  View,
  unit: () => null,
  toCsv: (d) => ({
    header: ['Time', 'Event', 'Device', 'Severity'],
    rows: d.rows.map((r) => [r.time, r.label, r.device, r.severity]),
  }),
});
