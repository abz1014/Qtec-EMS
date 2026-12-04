import type { Overview, OverviewDevice, OverviewValue } from '@qtech-ems/contracts';
import { json, type MockHandler } from '../../../handlers/types';
import { getMockupData, MOCKUP_NOW } from '../demo-data';
import { fixtureLatest } from './devices';
import { activeMeters, isoAgo, MOCKUP_DAY_START } from './topology';

/**
 * Fixture-mode GET /overview (owner: FX1): the mockup's active meters (retired never listed or counted)
 * with live values at the demo clock and today's energy 00:00 -> demo now (`today_kwh`). The offline
 * meter is listed offline with its last-seen 6.8 h before now and no live values.
 */
export function fixtureOverview(now = Date.now()): Overview {
  const d = getMockupData();
  const devices: OverviewDevice[] = activeMeters().map((m) => {
    const latest = fixtureLatest(m.id, now)!;
    const values: Record<string, OverviewValue> = {};
    for (const l of latest.values)
      values[l.key] = { value: l.value, quality: l.quality, time: l.time, unit: l.unit };
    return {
      id: m.id,
      name: m.name,
      online: m.online,
      last_seen: m.online ? new Date(now).toISOString() : isoAgo(6.8, now),
      values,
      today_kwh: d.energy(m.id, MOCKUP_DAY_START, MOCKUP_NOW, 'total'),
      today_complete: m.online,
    };
  });
  return { generated_at: new Date(now).toISOString(), devices };
}

export const overviewHandler: MockHandler = ({ path }) =>
  path === '/overview' ? json(fixtureOverview()) : undefined;
