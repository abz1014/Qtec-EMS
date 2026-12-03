import type { Energy, EnergyBucket, EnergyGrain, EventItem, EventsPage } from '../types';
import { gatewayOutage, listDevices, offlineSinceOf } from './engine';

/** Simulated /energy and /events. Deterministic so screenshots and tests are stable. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OFFSET = 5 * HOUR; // Asia/Karachi, no DST

const BASE_KW: Record<number, number> = { 10: 392, 11: 228, 12: 152, 13: 36 };

/** Pseudo-random in [0,1) from an integer seed. */
function rnd(n: number): number {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function floorTo(ms: number, grain: EnergyGrain): number {
  if (grain === 'hour') return Math.floor((ms + OFFSET) / HOUR) * HOUR - OFFSET;
  const d = new Date(ms + OFFSET);
  if (grain === 'day')
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - OFFSET;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - OFFSET;
}
function nextOf(ms: number, grain: EnergyGrain): number {
  if (grain === 'hour') return ms + HOUR;
  if (grain === 'day') return ms + DAY;
  const d = new Date(ms + OFFSET);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - OFFSET;
}

/** Plant load shape: a working-day curve with a night base. */
function shape(hour: number): number {
  const day = Math.exp(-(((hour - 13) / 5.5) ** 2));
  return 0.4 + 0.5 * day;
}

const METRIC_SCALE: Record<string, number> = { e_act_del: 1, e_act_rec: 0.015, e_react_del: 0.38 };

/**
 * Reactive-to-active energy ratio by hour: a lightly loaded plant draws relatively more reactive power, so
 * the power factor dips below 0.90 overnight and recovers (about 0.96) at the daytime peak.
 */
function reactiveRatio(hour: number): number {
  return 0.29 + 0.3 * (1 - (shape(hour) - 0.4) / 0.5);
}

export function energy(q: URLSearchParams): Energy | { error: string } {
  const grain = (q.get('grain') ?? 'hour') as EnergyGrain;
  const from = Date.parse(q.get('from') ?? '');
  const to = Date.parse(q.get('to') ?? '');
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return { error: 'bad range' };
  const ids = q.getAll('deviceId').flatMap((s) => s.split(','));
  const keys = q.getAll('tagKey').flatMap((s) => s.split(','));
  const known = new Map(listDevices().map((d) => [d.id, d]));
  const now = Date.now();
  const tags: Energy['tags'] = [];

  for (const id of ids) {
    const dev = known.get(id);
    if (!dev) return { error: `unknown device ${id}` };
    for (const key of keys) {
      const scale = METRIC_SCALE[key] ?? 1;
      const series: EnergyBucket[] = [];
      let n = 0;
      for (let t = floorTo(from, grain); t < to && t <= now; t = nextOf(t, grain)) {
        n++;
        const end = nextOf(t, grain);
        const expected = (end - t) / 60_000;
        // an offline meter recorded nothing after it stopped answering (a fixed instant, see the engine)
        const lastSeen = offlineSinceOf(dev.id, now) ?? now;
        if (t > lastSeen) continue;
        const covered = Math.min(end, lastSeen, now) - t;
        const minutes = Math.round(covered / 60_000);
        let hours = 0;
        const step = grain === 'hour' ? HOUR : HOUR;
        for (let s = t; s < t + covered; s += step) {
          const h = new Date(s + OFFSET).getUTCHours();
          hours +=
            shape(h) *
            (0.9 + 0.2 * rnd(s / HOUR + dev.unit_id)) *
            (key === 'e_react_del' ? reactiveRatio(h) / scale : 1);
        }
        const wh = Math.round(
          (BASE_KW[dev.unit_id] ?? 50) * 1000 * scale * Math.min(hours, covered / HOUR || 0) * 1,
        );
        const seed = Math.floor(t / HOUR) + dev.unit_id * 1000;
        const gap = grain !== 'month' && dev.unit_id === 12 && seed % 19 === 0 ? 3 : 0;
        const reset = grain !== 'month' && dev.unit_id === 11 && seed % 41 === 0 ? 1 : 0;
        const complete = minutes >= expected && !gap && !reset;
        series.push({
          ts: new Date(t).toISOString(),
          energy: String(wh),
          energyKwh: wh / 1000,
          nOk: Math.max(0, minutes - gap),
          nGap: gap,
          nReset: reset,
          minutes,
          expectedMinutes: expected,
          complete,
        });
      }
      void n;
      tags.push({ deviceId: id, tagKey: key, unit: key === 'e_react_del' ? 'VARh' : 'Wh', series });
    }
  }
  return { grain, from: q.get('from')!, to: q.get('to')!, tags };
}

/* ---- events ---- */

/**
 * Deterministic event history. Everything is derived from a fixed start date and a seeded generator, never
 * from "now minus N minutes", so the global Events page, every device's Logs tab and the status shown on
 * the other pages tell the same story on every request and every reload.
 */
const HISTORY_START = Date.UTC(2026, 6, 1) - OFFSET; // 1 Jul 2026 00:00 PKT

/** Stable id from the event itself, so the same event has the same id on every request. */
function eventId(time: number, kind: string, deviceId: string | null): string {
  let h = 0;
  for (const c of `${kind}|${deviceId ?? ''}`) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `0194${time.toString(16).padStart(12, '0').slice(-8)}-0000-7000-8000-${h.toString(16).padStart(12, '0')}`;
}
const iso = (ms: number) => new Date(ms).toISOString().replace('Z', '000Z');

type RawEvent = { time: number; item: Omit<EventItem, 'id' | 'time'> };

/** Seeded history from the fixed start date up to `until`. Does not depend on the clock. */
function seededEvents(until: number): RawEvent[] {
  const devs = listDevices();
  const out: RawEvent[] = [];
  const add = (
    time: number,
    deviceId: string | null,
    kind: string,
    detail: Record<string, unknown>,
  ) => {
    if (time <= until) out.push({ time, item: { deviceId, kind, detail } });
  };
  const days = Math.floor((until - HISTORY_START) / DAY) + 1;

  // the collector was installed on day 0
  add(HISTORY_START + 9 * HOUR + 30 * 60_000, null, 'service_start', {
    version: '0.4.2',
    devices: devs.length,
  });
  for (const d of devs)
    if (d.unit_id !== 13)
      add(HISTORY_START + 9 * HOUR + 30 * 60_000 + 4_000, d.id, 'block_split', {
        block: 'energy',
        from_regs: 24,
        into: [12, 12],
      });

  for (let day = 0; day < days; day++) {
    const d0 = HISTORY_START + day * DAY;
    // about one communication drop per meter every two to three weeks; short, and always restored
    for (const d of devs) {
      if (d.unit_id === 13) continue;
      const r = rnd(day * 31 + d.unit_id * 7 + 1);
      if (r < 0.05) {
        const at = d0 + Math.floor(rnd(day + d.unit_id * 13) * 22 * HOUR) + HOUR;
        const downtime = 45 + Math.floor(rnd(day * 3 + d.unit_id) * 600); // 45 s to about 11 min
        add(at, d.id, 'comm_fail', { reason: 'timeout', retries: 3 });
        add(at + downtime * 1000, d.id, 'comm_restored', { downtime_s: downtime });
      }
      // a counter rollover is rare
      if (rnd(day * 17 + d.unit_id * 5 + 2) < 0.004)
        add(d0 + 3 * HOUR + Math.floor(rnd(day + d.unit_id) * HOUR), d.id, 'counter_reset', {
          tag: 'e_act_del',
          previous: 884_201 + day,
          current: 12,
        });
    }
    // planned site work: a configuration change now and then, a maintenance restart about monthly
    if (rnd(day * 11 + 3) < 0.06)
      add(d0 + 10 * HOUR + Math.floor(rnd(day) * 4 * HOUR), null, 'config_changed', {
        revision: 3 + (day % 5),
        changed: ['poll_interval_ms'],
      });
    if (day > 0 && day % 70 === 12) {
      add(d0 + 2 * HOUR + 10 * 60_000, null, 'service_stop', { reason: 'shutdown' });
      add(d0 + 2 * HOUR + 12 * 60_000, null, 'service_start', {
        version: '0.4.2',
        devices: devs.length,
      });
    }
  }

  return out;
}

/** Events tied to the live status (not random): they use the same fixed instants as the other pages. */
function statusEvents(now: number): RawEvent[] {
  const devs = listDevices();
  const out: RawEvent[] = [];
  // the shared gateway outage that the trends show as a gap (online meters only): most recent occurrence
  const { start: g0, end: g1 } = gatewayOutage(now);
  for (const d of devs) {
    const since = offlineSinceOf(d.id, now);
    if (since !== null) {
      // an offline meter: its Communication lost event is the instant every page shows as "since"
      out.push({
        time: since,
        item: { deviceId: d.id, kind: 'comm_fail', detail: { reason: 'timeout', retries: 3 } },
      });
      continue;
    }
    if (g0 <= now)
      out.push({
        time: g0,
        item: { deviceId: d.id, kind: 'comm_fail', detail: { reason: 'timeout', retries: 3 } },
      });
    if (g1 <= now)
      out.push({
        time: g1,
        item: {
          deviceId: d.id,
          kind: 'comm_restored',
          detail: { downtime_s: Math.round((g1 - g0) / 1000) },
        },
      });
  }
  return out;
}

let cache: { day: number; items: RawEvent[] } | null = null;
function allEvents(): EventItem[] {
  const now = Date.now();
  const day = Math.floor((now + OFFSET) / DAY);
  // the seeded part is built through the end of today once per day; later events are hidden per request
  if (!cache || cache.day !== day) cache = { day, items: seededEvents(floorTo(now, 'day') + DAY) };
  const raw = [...cache.items, ...statusEvents(now)].filter((e) => e.time <= now);
  // newest first; ties broken by kind and device so the order never changes between requests
  raw.sort(
    (a, b) =>
      b.time - a.time ||
      a.item.kind.localeCompare(b.item.kind) ||
      (a.item.deviceId ?? '').localeCompare(b.item.deviceId ?? ''),
  );
  return raw.map((e) => ({
    id: eventId(e.time, e.item.kind, e.item.deviceId),
    time: iso(e.time),
    ...e.item,
  }));
}

const enc = (i: number) =>
  btoa(String(i)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const dec = (c: string) => {
  try {
    return Number(atob(c.replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return NaN;
  }
};

export function events(q: URLSearchParams): EventsPage {
  const limit = Math.min(500, Math.max(1, Number(q.get('limit') ?? 100)));
  const dev = q.get('deviceId');
  const kind = q.get('kind');
  const start = q.get('cursor') ? dec(q.get('cursor')!) : 0;
  const rows = allEvents().filter(
    (e) => (!dev || e.deviceId === dev) && (!kind || e.kind === kind),
  );
  const from = Number.isFinite(start) ? start : 0;
  const items = rows.slice(from, from + limit);
  return { items, nextCursor: from + limit < rows.length ? enc(from + limit) : null };
}
