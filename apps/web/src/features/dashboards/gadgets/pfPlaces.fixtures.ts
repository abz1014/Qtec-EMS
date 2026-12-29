/** Two places for the power factor tests: A's old meter had no kvarh counter until 10:00 site time, B never moved. */
import { energyResponse } from './test-utils';

export const CHANGE = Date.parse('2026-12-02T05:00:00Z'); // 10:00 in Pakistan, on an interval border
const DAY_START = Date.parse('2026-12-02T01:00:00Z'); // the production day starts at 06:00
const DAY = 86_400_000;

export interface Gap {
  from: number;
  to: number;
}

export const TODAY_GAP: Gap[] = [{ from: DAY_START, to: CHANGE }];
/** Yesterday: the same, and another one that starts after the time today is compared up to. */
export const YESTERDAY_GAPS: Gap[] = [
  { from: DAY_START - DAY, to: CHANGE - DAY },
  { from: DAY_START - DAY + 11 * 3_600_000, to: DAY_START },
];

/**
 * `/energy/nodes`: A uses 8 kWh and 6 kvarh an hour, B 12 kWh and none. As the API does, A has no kvarh at all for a
 * time in which its meter had no counter.
 */
export function twoPlaces(
  u: URL,
  gaps: Gap[],
  value: (t: number, id: string, reactive: boolean) => number | null = (_t, id, reactive) =>
    id === 'a' ? (reactive ? 6000 : 8000) : reactive ? 0 : 12_000,
) {
  const reactive = u.searchParams.get('tagKey') === 'e_react_del';
  const without = (t: number, id: string) =>
    reactive && id === 'a' && gaps.some((g) => t >= g.from && t < g.to);
  const body = energyResponse(u, (t, id) => (without(t, id) ? null : value(t, id, reactive))) as {
    devices: Array<{ deviceId: string; noCounter?: unknown }>;
  };
  const from = Date.parse(u.searchParams.get('from')!);
  const to = Date.parse(u.searchParams.get('to')!);
  const mine = gaps
    .filter((g) => g.from < to && g.to > from)
    .map((g) => ({
      from: new Date(Math.max(g.from, from)).toISOString(),
      to: new Date(Math.min(g.to, to)).toISOString(),
      deviceId: 'old',
    }));
  if (reactive && mine.length > 0)
    for (const d of body.devices) if (d.deviceId === 'a') d.noCounter = mine;
  return body;
}
