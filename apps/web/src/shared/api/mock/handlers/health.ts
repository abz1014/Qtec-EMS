import * as engine from '../engine';
import { json, type MockHandler } from './types';

const HOUR = 3_600_000;
/** Per-meter data health. The Workshop meter has been offline for 4 h; the others lose a little to gaps. */
const LOSS: Record<string, number> = { 'mtr-10': 0.1, 'mtr-11': 1.1, 'mtr-12': 5.9 };

function perDevice(from: number, to: number) {
  const span = Math.max(HOUR, to - from);
  return engine.listDevices().map((d) => {
    const off = d.id === 'mtr-13' ? Math.min(4 * HOUR, span) / span : 0;
    const pct = Math.max(0, 100 * (1 - off) - (LOSS[d.id] ?? 0));
    return {
      id: d.id,
      pct: Math.round(pct * 100) / 100,
      lastGood: new Date(d.id === 'mtr-13' ? to - 4 * HOUR : to).toISOString(),
      // the offline meter says so, while the window is the present one
      ...(d.id === 'mtr-13' && Date.now() - to < 5 * 60_000
        ? {
            noData: {
              since: new Date(to - 4 * HOUR).toISOString(),
              cause: 'no_meter_replies',
              message: 'Collector running, no meter replies (RS-485/gateway/setup)',
            },
          }
        : {}),
    };
  });
}

/** GET /health in the mock: a healthy server with a few alarm write counters (the real body, see contracts `Health`). */
const MOCK_HEALTH = {
  status: 'ok',
  db: 'up',
  live: 'up',
  version: 'mock',
  mock: true,
  alarmWrites: { queued: 0, coalesced: 3, extremesMerged: 1, dropped: 0, deadLetters: 0 },
};

export const healthHandler: MockHandler = ({ path, url }) => {
  if (path === '/health') return json(MOCK_HEALTH);
  if (path === '/data-health') {
    const nodeId = url.searchParams.get('nodeId');
    // A node id containing "empty" mimics a node with no devices (pct null with a reason).
    if (nodeId?.includes('empty'))
      return json({
        pct: null,
        goodSlots: 0,
        expectedSlots: 0,
        devices: [],
        reason: `node "${nodeId}" has no devices below it`,
      });
    const to = Date.parse(url.searchParams.get('to') ?? '') || Date.now();
    const from = Date.parse(url.searchParams.get('from') ?? '') || to - 24 * HOUR;
    const devices = perDevice(from, to);
    const pct = devices.reduce((a, d) => a + d.pct, 0) / devices.length;
    const expectedSlots = Math.round(((to - from) / 60_000) * devices.length);
    return json({
      pct: Math.round(pct * 100) / 100,
      goodSlots: Math.round((expectedSlots * pct) / 100),
      expectedSlots,
      devices,
    });
  }
  return undefined;
};
