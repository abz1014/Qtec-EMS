import { replacedNotes } from './report-places';
import type { HierarchySnapshot } from './report-scope';

const at = (s: string) => Date.parse(s);

describe('the line of a report about a replaced meter', () => {
  const snap = {
    devices: [
      { id: 'a', name: 'a' },
      { id: 'b', name: 'b' },
    ],
  } as unknown as HierarchySnapshot;
  // no meter from 1 November to 11 November
  const links = [
    {
      oldDeviceId: 'a',
      newDeviceId: 'b',
      oldEndAt: '2026-11-01T00:00:00+05:00',
      newStartAt: '2026-11-11T00:00:00+05:00',
    },
  ];
  const line = (from: string, to: string) =>
    replacedNotes(
      snap,
      links,
      ['b'],
      { from: at(`${from}T00:00:00+05:00`), to: at(`${to}T00:00:00+05:00`) } as never,
      at('2026-12-01T00:00:00+05:00'),
    );
  const said = (missing: string) => [
    `Meter replaced on 01 Nov 00:00: a by b; no data for ${missing}.`,
  ];

  it('counts only the part of the time with no meter that lies in the period', () => {
    expect(line('2026-11-05', '2026-11-06')).toEqual(said('1 day'));
    expect(line('2026-10-25', '2026-11-04')).toEqual(said('3 days'));
    expect(line('2026-11-09', '2026-11-20')).toEqual(said('2 days'));
    expect(line('2026-10-25', '2026-11-20')).toEqual(said('10 days'));
  });
});
