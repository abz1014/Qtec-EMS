import { locationMeter, placeIndex, placeTimes } from './alarm-places';

const link = (oldDeviceId: string, newDeviceId: string, end: string, start = end) => ({
  oldDeviceId,
  newDeviceId,
  oldEndAt: new Date(`2026-11-10T${end}:00Z`),
  newStartAt: new Date(`2026-11-10T${start}:00Z`),
});
const at = (t: string) => new Date(`2026-11-10T${t}:00Z`);
// z -> a -> b
const links = [link('z', 'a', '06:00'), link('a', 'b', '10:30', '10:50')];
const none = () => false;

describe('alarms of a place with replaced meters (F-11)', () => {
  it('leaves meters that no link names as they are', () => {
    expect(placeTimes(['x'], links, none)).toEqual([{ deviceId: 'x' }]);
    expect(placeTimes([], links, none)).toEqual([]);
    expect(locationMeter('x', at('01:00'), placeIndex(links), none)).toBe('x');
  });

  it('gives the current meter its earlier ones, each for its own time', () => {
    expect(placeTimes(['b'], links, none)).toEqual([
      { deviceId: 'b', from: at('10:50'), orOpen: true },
      { deviceId: 'a', from: at('06:00'), to: at('10:30') },
      { deviceId: 'z', to: at('06:00') },
    ]);
    expect(locationMeter('z', at('05:59'), placeIndex(links), none)).toBe('b');
    expect(locationMeter('a', at('09:00'), placeIndex(links), none)).toBe('b');
  });

  it('keeps the old place apart from the new one of a spare', () => {
    const standing = (id: string) => id === 'a';
    expect(placeTimes(['a'], links, none)).toEqual([{ deviceId: 'a' }]);
    expect(placeTimes(['a'], links, standing)).toEqual([{ deviceId: 'a', from: at('10:30') }]);
    expect(locationMeter('a', at('10:30'), placeIndex(links), standing)).toBe('a');
    expect(locationMeter('a', at('05:00'), placeIndex(links), standing)).toBeNull();
  });

  it('lets an old meter named beside its place add nothing of its own', () => {
    expect(placeTimes(['z', 'a', 'b'], links, none)).toEqual(placeTimes(['b'], links, none));
    // without the place each old meter answers for itself
    expect(placeTimes(['z', 'a'], links, none)).toEqual([{ deviceId: 'z' }, { deviceId: 'a' }]);
    // a spare in use again keeps what it raised at its new place
    expect(placeTimes(['a', 'b'], links, (id) => id === 'a')[0]).toEqual({
      deviceId: 'a',
      from: at('10:30'),
    });
  });

  it('ignores an undone link', () => {
    const undone = links.map((l) => ({ ...l, undoneAt: at('12:00') }));
    expect(placeTimes(['b'], undone, none)).toEqual([{ deviceId: 'b' }]);
    expect(locationMeter('a', at('09:00'), placeIndex(undone), none)).toBe('a');
  });
});
