import type { LiveSnapshot, LiveUpdate } from '@qtech-ems/contracts';
import { isFixtureMode } from '../../../fixtureMode';
import { activeMeters, liveValues } from './topology';

/**
 * Fixture-mode live source (owner: FX1). `null` = MockEventSource keeps using the simulated engine.
 * Deterministic pixels: the snapshot and every tick carry the same static values (the mockup's live reading
 * at tick 0); only the timestamp moves. The 5 minute backfill gives sparklines some texture from the same
 * generator (ticks 60..1, one per 5 s, oldest first), so the line is stable between reloads.
 */
export interface FixtureLiveSource {
  backfill(): LiveUpdate[];
  snapshot(): LiveSnapshot;
  tick(): LiveUpdate[];
}

const KEYS = ['p_total'] as const;

function updates(tickN: number, time: string, keys: readonly string[] | null): LiveUpdate[] {
  const out: LiveUpdate[] = [];
  for (const m of activeMeters()) {
    const lv = liveValues(m.id, tickN, time);
    if (!lv || !lv.online) continue;
    for (const [key, val] of Object.entries(lv.values)) {
      if (keys && !keys.includes(key)) continue;
      out.push({ device_id: m.id, key, v: val.v, q: val.q, t: time });
    }
  }
  return out;
}

export function createFixtureLiveSource(now: () => number = Date.now): FixtureLiveSource {
  return {
    backfill() {
      const end = now();
      const out: LiveUpdate[] = [];
      for (let i = 60; i >= 1; i--)
        out.push(...updates(i, new Date(end - i * 5000).toISOString(), KEYS));
      return out;
    },
    snapshot() {
      const t = new Date(now()).toISOString();
      return {
        devices: activeMeters().map((m) => {
          const lv = liveValues(m.id, 0, t)!;
          return { id: m.id, online: lv.online, values: lv.values };
        }),
      };
    },
    tick() {
      return updates(0, new Date(now()).toISOString(), null);
    },
  };
}

export const fixtureLiveSource: FixtureLiveSource | null = isFixtureMode()
  ? createFixtureLiveSource()
  : null;
