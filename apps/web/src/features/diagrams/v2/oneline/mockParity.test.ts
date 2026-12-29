import type { AlarmListResponse } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import { alarmsHandler } from '@/shared/api/mock/handlers/alarms';
import { mockTopology } from '@/shared/api/mock/handlers/topology';
import { meterBadgesAd3 } from './model';

/** The practice data as the API: the badges built from `GET /alarms` count what `/topology` counts per meter. */
describe('one-line badges on the practice data', () => {
  it('each meter has the number of alarms /topology gives it', async () => {
    const read = async (view: string) => {
      const url = new URL(`http://x/alarms?view=${view}&siteId=site1&limit=100`);
      url.searchParams.set('priority', 'high,medium,low');
      const res = alarmsHandler({
        path: '/alarms',
        method: 'GET',
        url,
        body: undefined,
        headers: new Headers(),
      });
      const body = (await res!.json()) as AlarmListResponse;
      expect(body.nextCursor).toBeNull();
      return body.items;
    };
    const badges = meterBadgesAd3([...(await read('active')), ...(await read('unacked'))]);
    const devices = mockTopology().connections.flatMap((c) => c.devices);
    expect(badges.size).toBeGreaterThan(0);
    for (const d of devices) expect(badges.get(d.id)?.count ?? 0, d.id).toBe(d.activeAlarms);
  });
});
