import type { Energy, EnergyBucket, EnergyGrain, EventItem, EventsPage } from '../types';
import { listDevices } from './engine';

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
        // the Workshop meter went offline 4 h ago: nothing recorded since
        const lastSeen = dev.unit_id === 13 ? now - 4 * HOUR : now;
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

const KINDS: { kind: string; detail: (i: number) => Record<string, unknown>; site?: boolean }[] = [
  { kind: 'comm_fail', detail: () => ({ reason: 'timeout', retries: 3 }) },
  { kind: 'comm_restored', detail: (i) => ({ downtime_s: 20 + (i % 9) * 35 }) },
  {
    kind: 'counter_reset',
    detail: (i) => ({ tag: 'e_act_del', previous: 884_201 + i, current: 12 }),
  },
  { kind: 'block_split', detail: () => ({ block: 'energy', from_regs: 24, into: [12, 12] }) },
  {
    kind: 'config_changed',
    detail: (i) => ({ revision: 3 + (i % 5), changed: ['poll_interval_ms'] }),
    site: true,
  },
  { kind: 'service_start', detail: () => ({ version: '0.4.2', devices: 4 }), site: true },
  { kind: 'service_stop', detail: () => ({ reason: 'shutdown' }), site: true },
  { kind: 'watchdog_restart', detail: () => ({ stalled_s: 95 }), site: true },
];

let cache: EventItem[] | null = null;
function allEvents(): EventItem[] {
  if (cache) return cache;
  const devs = listDevices();
  const now = Date.now();
  const out: EventItem[] = [];
  let t = now - 40_000;
  for (let i = 0; i < 160; i++) {
    // strictly newest first: each event is older than the previous one, gaps get wider the further back
    if (i > 0) t -= 4 * 60_000 + Math.floor(rnd(i) * 9 * 60_000) + i * 20_000;
    const k = KINDS[Math.floor(rnd(i + 7) * KINDS.length)]!;
    const dev = devs[Math.floor(rnd(i + 3) * devs.length)]!;
    out.push({
      id: `0194${(100000 - i).toString(16).padStart(8, '0')}-0000-7000-8000-${i.toString(16).padStart(12, '0')}`,
      time: new Date(t).toISOString().replace('Z', '000Z'),
      deviceId: k.site ? null : dev.id,
      kind: k.kind,
      detail: k.detail(i),
    });
  }
  cache = out;
  return out;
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
