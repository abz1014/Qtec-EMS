import { describe, expect, it } from 'vitest';
import type { EventItem } from '@qtech-ems/contracts';
import { eventsFromFeed } from '@/features/alarms/v2/events';
import { buildRecentEvents } from '@/features/dashboards/gadgets/RecentEvents';
import { commTimeline } from '@/features/dashboards/v2/gadgets/operations/model';
import { isHousekeeping } from './model';

const at = Date.UTC(2026, 11, 2, 10);
const ev = (id: string, kind: string, detail: Record<string, unknown> = {}): EventItem => ({
  id,
  time: new Date(at).toISOString(),
  deviceId: 'm1',
  kind,
  detail,
});
// the collector's all-clear at its own start, and a real warning with its real end
const items = [
  ev('start', 'partial_read_restored', { start: true }),
  ev('warn', 'partial_read'),
  ev('end', 'partial_read_restored'),
];

describe('the all-clear of a collector start is in no event list', () => {
  it('is recognised by its start mark only', () => {
    expect(items.map(isHousekeeping)).toEqual([true, false, false]);
  });

  it('alarm system events', () => {
    expect(eventsFromFeed(items)).toHaveLength(2);
  });

  it('recent events gadget', () => {
    expect(buildRecentEvents(items, new Map(), null, 10).rows.map((r) => r.id)).toEqual([
      'warn',
      'end',
    ]);
  });

  it('communication timeline, with readable names for the two kinds', () => {
    const rows = commTimeline([], items, at + 1000, { from: at - 1000, to: at + 1000 });
    expect(rows.map((r) => r.text)).toEqual(['Partial read', 'All registers reading']);
  });
});
