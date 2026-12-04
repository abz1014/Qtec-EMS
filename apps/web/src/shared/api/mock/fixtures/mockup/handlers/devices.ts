import type { DeviceLatest, LatestValue } from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from '../../../handlers/types';
import { getMockupData, MOCKUP_NOW, MOCKUP_START } from '../demo-data';
import { fixtureDevices, LIVE_UNITS, liveValues, MOCKUP_DAY_START, GOOD, BAD } from './topology';

/** Cumulative-energy tags are raw counters in Wh/VARh/VAh; the demo data is kWh, so x1000. */
function counters(id: string): Record<string, number> {
  const d = getMockupData();
  return {
    e_act_del: Math.round(d.energy(id, MOCKUP_START, MOCKUP_NOW, 'total') * 1000),
    e_react_del: Math.round(d.kvarh(id, MOCKUP_START, MOCKUP_NOW, 'total') * 1000),
    p_dmd_peak: d.peakDemand(id, MOCKUP_DAY_START, MOCKUP_NOW, 'total').v ?? 0,
  };
}

/** `/devices/:id/latest` at the demo clock: the live map plus counters and today's peak demand. */
export function fixtureLatest(id: string, now = Date.now()): DeviceLatest | null {
  const t = new Date(now).toISOString();
  const lv = liveValues(id, 0, t);
  if (!lv) return null;
  const c = counters(id);
  const values: LatestValue[] = Object.keys(LIVE_UNITS).map((key) => {
    const live = lv.values[key];
    const raw = live ? live.v : (c[key] ?? null);
    return {
      key,
      unit: LIVE_UNITS[key] ?? null,
      value: lv.online ? raw : null,
      quality: lv.online ? GOOD : BAD,
      time: t,
    };
  });
  return { device_id: id, values };
}

/** Fixture-mode devices (owner: FX1): GET /devices, /devices/:id, /devices/:id/tags, /devices/:id/latest. */
export const devicesHandler: MockHandler = ({ path }) => {
  if (path === '/devices') return json(fixtureDevices());
  const latest = /^\/devices\/([^/]+)\/latest$/.exec(path);
  if (latest) {
    const l = fixtureLatest(decodeURIComponent(latest[1]!));
    return l ? json(l) : notFound('unknown device');
  }
  const tags = /^\/devices\/([^/]+)\/tags$/.exec(path);
  if (tags) {
    const id = decodeURIComponent(tags[1]!);
    if (!fixtureDevices().some((d) => d.id === id)) return notFound('unknown device');
    return json(
      Object.keys(LIVE_UNITS)
        .sort()
        .map((key) => ({ key, unit: LIVE_UNITS[key] ?? null, is_counter: key.startsWith('e_') })),
    );
  }
  const one = /^\/devices\/([^/]+)$/.exec(path);
  if (one) {
    const d = fixtureDevices().find((x) => x.id === decodeURIComponent(one[1]!));
    return d ? json(d) : notFound('unknown device');
  }
  return undefined;
};
