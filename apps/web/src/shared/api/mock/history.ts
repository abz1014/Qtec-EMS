import type { Energy, EnergyBucket, EnergyGrain, EventItem, EventsPage } from '../types';
import { listDevices } from './engine';
import { DAY, HOUR, SITE_OFFSET as OFFSET, energyWh, lastSeenMs, nowMinute, rnd } from './series';

/** Simulated /energy and /events. Deterministic so screenshots and tests are stable. */

const METRIC_SCALE: Record<string, number> = { e_act_del: 1, e_act_rec: 0.015, e_react_del: 0.38 };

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

export function energy(q: URLSearchParams): Energy | { error: string } {
  const grain = (q.get('grain') ?? 'hour') as EnergyGrain;
  const from = Date.parse(q.get('from') ?? '');
  const to = Date.parse(q.get('to') ?? '');
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return { error: 'bad range' };
  const ids = q.getAll('deviceId').flatMap((s) => s.split(','));
  const keys = q.getAll('tagKey').flatMap((s) => s.split(','));
  const known = new Map(listDevices().map((d) => [d.id, d]));
  const now = nowMinute();
  const tags: Energy['tags'] = [];

  for (const id of ids) {
    const dev = known.get(id);
    if (!dev) return { error: `unknown device ${id}` };
    for (const key of keys) {
      const scale = METRIC_SCALE[key] ?? 1;
      const series: EnergyBucket[] = [];
      const lastSeen = lastSeenMs(dev.unit_id, now);
      for (let t = floorTo(from, grain); t < to && t <= now; t = nextOf(t, grain)) {
        const end = nextOf(t, grain);
        const expected = (end - t) / 60_000;
        if (t > lastSeen) continue;
        const minutes = Math.round((Math.min(end, lastSeen, now) - t) / 60_000);
        const wh = Math.round(energyWh(dev.unit_id, t, end, now) * scale);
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
