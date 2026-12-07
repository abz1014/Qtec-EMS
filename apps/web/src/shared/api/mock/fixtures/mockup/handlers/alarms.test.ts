import { describe, expect, it, vi } from 'vitest';
import { ALARM_CATEGORIES, AlarmListQuerySchema } from '@qtech-ems/contracts';
import { getMockupData } from '../demo-data';
import { ask } from './testUtil';
import { alarmsHandler } from './alarms';
import { eventsHandler, fxEvents } from './events';
import { isoOf } from './fxCommon';
import { countAlarmsAd3 } from '../../../../../alarms/counts';

const D = getMockupData();
type Item = {
  id: string;
  kind: string;
  priority: string;
  state: string;
  category: string;
  deviceId: string | null;
  extremeValue: number | null;
  extremePhase: string | null;
  durationS: number | null;
  magnitudePct: number | null;
  acknowledgedAt: string | null;
  startedAt: string;
};
const list = async (search: string) =>
  (await ask(alarmsHandler, '/alarms', search))!.body as {
    items: Item[];
    nextCursor: string | null;
  };

describe('fixture alarms', () => {
  it('counts per AD-B3: active or unacknowledged, per priority (H3 / M2 / L3, unacked 7)', async () => {
    const c = (await ask(alarmsHandler, '/alarms/counts'))!.body;
    expect(c).toEqual({ high: 3, medium: 2, low: 3, info: 0, unacked: 7, shelved: 0 });
    // derived independently from the demo rows: (active OR not acknowledged), not shelved/suppressed (none)
    const rows = D.alarms({ kind: 'alarm' }).filter((a) => a.active || !a.acked);
    expect(rows.filter((a) => a.priority === 'H')).toHaveLength(3);
    expect(rows.filter((a) => !a.acked)).toHaveLength(7);
    // a return-to-normal alarm nobody acknowledged is in the counts, the active-only header (2/2/2) is not
    expect(rows.some((a) => !a.active && !a.acked)).toBe(true);
    const active = D.activeCounts();
    expect([active.H, active.M, active.L]).toEqual([2, 2, 2]);
  });

  it('/alarms/active is the W5 shape with the same counts', async () => {
    const r = (await ask(alarmsHandler, '/alarms/active', '?siteId=site1'))!.body;
    // AD-B3 set: active plus returned-to-normal unacknowledged, so a client count of the list is H3 / M2 / L3 (DEV-020)
    expect(r.items).toHaveLength(8);
    expect(r.counts).toEqual({ high: 3, medium: 2, low: 3, unacknowledged: 7 });
    expect(countAlarmsAd3(r.items)).toMatchObject({ high: 3, medium: 2, low: 3 });
    expect(r.items.filter((a: Item) => a.state === 'active')).toHaveLength(6);
    expect((await ask(alarmsHandler, '/alarms/active', '?siteId=other'))!.status).toBe(404);
  });

  it('views follow the mockup tabs', async () => {
    expect((await list('?view=active&limit=100')).items).toHaveLength(6);
    const unacked = await list('?view=unacked&limit=100');
    expect(unacked.items).toHaveLength(D.alarms({ kind: 'alarm', acked: false }).length);
    expect(unacked.items.every((a) => a.acknowledgedAt === null)).toBe(true);
    const recent = await list('?view=recent&limit=100');
    expect(recent.items.length).toBe(D.alarms({ kind: 'alarm', from: D.NOW - 30 * 864e5 }).length);
    const sys = await list('?view=system_health&limit=100');
    expect(sys.items.every((a) => a.category === 'system_health')).toBe(true);
    expect(sys.items.length).toBe(
      D.alarms({ kind: 'event' }).length + D.alarms({ kind: 'alarm', type: 'comm_loss' }).length,
    );
    expect((await list('?view=all&limit=100')).items).toHaveLength(D.alarms().length);
  });

  it('priorities, categories (database list) and filters', async () => {
    const all = (await list('?view=all&limit=100')).items;
    expect(new Set(all.map((a) => a.priority))).toEqual(new Set(['high', 'medium', 'low']));
    expect(all.every((a) => (ALARM_CATEGORIES as readonly string[]).includes(a.category))).toBe(
      true,
    );
    const high = await list('?view=all&limit=100&priority=high');
    expect(high.items.every((a) => a.priority === 'high')).toBe(true);
    const pq = await list('?view=all&limit=100&category=power_quality');
    expect(pq.items.length).toBeGreaterThan(0);
    expect(pq.items.every((a) => a.category === 'power_quality')).toBe(true);
    const m05 = await list('?view=all&limit=100&deviceId=m05');
    expect(m05.items.every((a) => a.deviceId === 'm05')).toBe(true);
    const search = await list('?view=all&limit=100&q=counter%20reset');
    expect(search.items).toHaveLength(2);
    // a node covers its meters and below, counted once
    const area = await list('?view=all&limit=100&nodeId=area-b');
    expect(area.items.every((a) => ['m04', 'm05', 'm06'].includes(a.deviceId!))).toBe(true);
    expect((await ask(alarmsHandler, '/alarms', '?limit=7'))!.status).toBe(400);
  });

  it('ITIC points: voltage events carry extreme value, phase, duration and magnitude', async () => {
    const v = (await list('?view=all&limit=100&kind=voltage_ln')).items;
    expect(v).toHaveLength(13); // 12 ITIC events + the active low-voltage alarm
    const itic = v.filter((a) => a.durationS !== null);
    expect(itic).toHaveLength(12);
    for (const a of v) {
      expect(a.extremeValue).not.toBeNull();
      expect(['L1', 'L2', 'L3']).toContain(a.extremePhase);
      expect(a.magnitudePct).not.toBeNull();
    }
    const active = v.find((a) => a.state === 'active')!;
    expect(active).toMatchObject({
      deviceId: 'm05',
      extremeValue: 216.2,
      extremePhase: 'L2',
      durationS: null,
    });
    const src = D.alarms({ type: 'voltage_ln' }).find((a) => a.id === active.id)!;
    expect(active.magnitudePct).toBeCloseTo(src.magnitudePct!, 9);
    expect(active.startedAt).toBe(isoOf(src.time));
  });

  it('keyset pagination walks every alarm once, newest first', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: Item[]; nextCursor: string | null } = await list(
        `?view=all&limit=10${cursor ? `&cursor=${cursor}` : ''}`,
      );
      seen.push(...page.items.map((a) => a.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(D.alarms().map((a) => a.id));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('/alarms/history keeps the W5 page shape', async () => {
    const h = (await ask(alarmsHandler, '/alarms/history', '?state=cleared&limit=5'))!.body;
    expect(h.items).toHaveLength(5);
    expect(h.nextCursor).toBe('5');
    expect(h.items.every((a: Item) => a.state === 'cleared')).toBe(true);
  });

  it('passes rules and other requests on', async () => {
    expect(await ask(alarmsHandler, '/alarms/rules', '?siteId=site1')).toBeUndefined();
    expect(await ask(alarmsHandler, '/energy')).toBeUndefined();
  });

  it('query parses with the v2 contract', () => {
    expect(AlarmListQuerySchema.safeParse({ view: 'unacked', limit: '25' }).success).toBe(true);
  });
});

describe('fixture events', () => {
  it('lists system events and communication entries newest first', async () => {
    const r = (await ask(eventsHandler, '/events', '?limit=200'))!.body;
    const system = r.items.filter((e: { kind: string }) => e.kind === 'system');
    expect(system).toHaveLength(13);
    const comm = D.alarms({ kind: 'alarm', type: 'comm_loss' });
    const restored = comm.filter((a) => !a.active && a.clearedAt).length;
    expect(r.items).toHaveLength(13 + comm.length + restored);
    const times = r.items.map((e: { time: string }) => Date.parse(e.time));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(
      system.some((e: { detail: { category: string } }) => e.detail.category === 'Counter reset'),
    ).toBe(true);
    expect(fxEvents()).toHaveLength(r.items.length);
  });

  it('filters by device and kind and pages', async () => {
    const lost = (await ask(eventsHandler, '/events', '?kind=comm_lost&deviceId=m06'))!.body;
    expect(lost.items.every((e: { deviceId: string }) => e.deviceId === 'm06')).toBe(true);
    const p1 = (await ask(eventsHandler, '/events', '?limit=5'))!.body;
    expect(p1.items).toHaveLength(5);
    expect(p1.nextCursor).toBe('5');
  });
});

describe('fixture acknowledgement (fresh demo data: the shared instance is not touched)', () => {
  it('acknowledging lowers the unacknowledged count and is listed as acknowledged', async () => {
    vi.resetModules();
    const { alarmsHandler: fresh } = await import('./alarms');
    const active = (
      (await ask(fresh, '/alarms', '?view=active&limit=100'))!.body.items as Item[]
    ).find((a) => a.acknowledgedAt === null)!;
    const r = await ask(fresh, `/alarms/${active.id}/ack`, '', 'POST', {});
    expect(r!.status).toBe(201);
    expect(r!.body.acknowledgedAt).not.toBeNull();
    expect((await ask(fresh, '/alarms/counts'))!.body.unacked).toBe(6);
    expect((await ask(fresh, '/alarms/nope/ack', '', 'POST', {}))!.status).toBe(404);
    const bulk = await ask(fresh, '/alarms/ack', '', 'POST', { ids: ['A-1001'] });
    expect(bulk!.body.acknowledged).toBe(1);
    // the shared instance used by the other tests is unchanged
    expect((await ask(alarmsHandler, '/alarms/counts'))!.body.unacked).toBe(7);
  });
});
