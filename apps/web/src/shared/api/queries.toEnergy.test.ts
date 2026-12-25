import { describe, expect, it } from 'vitest';
import type { NodeEnergy } from '@qtech-ems/contracts';
import { toEnergy } from './queries';

describe('toEnergy', () => {
  it("passes on the API's share of the period and reason (F-10), and adds none of its own", () => {
    const d = { tagKey: 'e_act_del', unit: 'Wh', series: [], total: null, complete: false };
    const tags = toEnergy({
      grain: 'day',
      from: '',
      to: '',
      devices: [
        { ...d, deviceId: 'a', coverage: 0.93 },
        { ...d, deviceId: 'b', reason: 'communication_lost' },
      ],
    } as unknown as NodeEnergy).tags;
    expect(tags[0]).toMatchObject({ coverage: 0.93 });
    expect(tags[0]).not.toHaveProperty('reason');
    expect(tags[1]).toMatchObject({ reason: 'communication_lost' });
    expect(tags[1]).not.toHaveProperty('coverage');
  });
});
