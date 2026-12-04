import type { EventItem, EventsPage } from '@qtech-ems/contracts';
import { json, type MockHandler } from '../../../handlers/types';
import { data, isoOf, listParam } from './fxCommon';

/** The mockup's classification of a system event message (category and tone of the dot). */
export function classifyEvent(message: string): { category: string; tone: string } {
  if (/counter reset/i.test(message)) return { category: 'Counter reset', tone: 'cfg' };
  if (/watchdog/i.test(message)) return { category: 'Watchdog', tone: 'fail' };
  if (/service|collector/i.test(message)) return { category: 'Service', tone: 'svc' };
  if (/config|template|tariff/i.test(message)) return { category: 'Configuration', tone: 'cfg' };
  if (/signed/i.test(message)) return { category: 'User session', tone: '' };
  if (/report/i.test(message)) return { category: 'Report', tone: '' };
  if (/backup/i.test(message)) return { category: 'Backup', tone: 'ok' };
  if (/gap|repaired/i.test(message)) return { category: 'Data', tone: 'ok' };
  return { category: 'System', tone: '' };
}

/**
 * The mockup's System Events list: system events plus communication failed / restored entries from the
 * communication-loss alarms, newest first. Ids and times are the demo data's.
 */
export function fxEvents(): EventItem[] {
  const out: (EventItem & { t: number })[] = [];
  for (const e of data().alarms({ kind: 'event' })) {
    const c = classifyEvent(e.message);
    out.push({
      t: e.time,
      id: e.id,
      time: isoOf(e.time),
      deviceId: null,
      kind: 'system',
      detail: { message: e.message, category: c.category, tone: c.tone },
    });
  }
  for (const a of data().alarms({ kind: 'alarm', type: 'comm_loss' })) {
    out.push({
      t: a.time,
      id: `${a.id}-lost`,
      time: isoOf(a.time),
      deviceId: a.meterId,
      kind: 'comm_lost',
      detail: {
        message: `Communication failed: ${a.meterName}`,
        category: 'Communication',
        tone: 'fail',
      },
    });
    if (!a.active && a.clearedAt)
      out.push({
        t: a.clearedAt,
        id: `${a.id}-restored`,
        time: isoOf(a.clearedAt),
        deviceId: a.meterId,
        kind: 'comm_restored',
        detail: {
          message: `Communication restored: ${a.meterName}`,
          category: 'Communication',
          tone: 'ok',
        },
      });
  }
  return out.sort((a, b) => b.t - a.t).map(({ t: _t, ...e }) => e);
}

/** Fixture-mode handler (owner: FX2): GET /events. */
export const eventsHandler: MockHandler = ({ path, url }) => {
  if (path !== '/events') return undefined;
  const q = url.searchParams;
  const devices = listParam(q, 'deviceId');
  const kinds = listParam(q, 'kind');
  const limit = Math.min(Number(q.get('limit') ?? 50) || 50, 200);
  const start = Number(q.get('cursor') ?? 0) || 0;
  const items = fxEvents().filter(
    (e) =>
      (!devices.length || (e.deviceId !== null && devices.includes(e.deviceId))) &&
      (!kinds.length || kinds.includes(e.kind)),
  );
  return json({
    items: items.slice(start, start + limit),
    nextCursor: start + limit < items.length ? String(start + limit) : null,
  } satisfies EventsPage);
};
