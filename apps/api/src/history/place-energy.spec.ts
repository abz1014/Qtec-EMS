import type { PlaceLink } from '@qtech-ems/contracts';
import { placeEnergy, type PlaceTag } from './place-energy';
import type { DeviceRecord, HistoryRepository, MeterBounds, TagInfo } from './history.repository';

/** Everything stops at `endAt`, the minute an incomer was lost (F-11). */
describe('placeEnergy with an end', () => {
  const at = (hhmm: string) => new Date(`2025-11-10T${hhmm}:00Z`);
  const FROM = at('08:00');
  const TO = at('16:00');
  const END = at('12:20');

  const tag = (id: number, device_id: string): TagInfo => ({
    id,
    device_id,
    key: 'e_act_del',
    unit: 'kWh',
    is_counter: true,
    counter_factor: null,
  });
  const place = (...members: TagInfo[]): PlaceTag => ({ ...members[0]!, members });
  const meter = (id: string, retiredAt: string | null = null) =>
    ({
      id,
      enabled: retiredAt === null,
      retired_at: retiredAt === null ? null : at(retiredAt),
    }) as unknown as DeviceRecord;
  const link = (swap: string): PlaceLink => ({
    oldDeviceId: 'old',
    newDeviceId: 'new',
    oldEndAt: at(swap).toISOString(),
    newStartAt: at(swap).toISOString(),
  });

  /** The bounds each tag is read with; every tag answers with one row for the hour of the change. */
  async function read(
    links: PlaceLink[],
    tags: PlaceTag[],
    devices: DeviceRecord[],
  ): Promise<{ bounds: Record<number, MeterBounds>; expected: string[] }> {
    let asked = new Map<number, MeterBounds>();
    const history = {
      energy: (
        ids: number[],
        _f: Date,
        _t: Date,
        _g: string,
        bounds?: Map<number, MeterBounds>,
      ) => {
        asked = bounds ?? new Map();
        return Promise.resolve(
          ids.map((tag_id) => ({
            tag_id,
            ts: at('12:00'),
            energy: '1',
            n_ok: '1',
            n_gap: '0',
            n_reset: '0',
            minutes: '1',
            expected_minutes: '60',
            complete: false,
          })),
        );
      },
    } as unknown as HistoryRepository;
    const rows = await placeEnergy(history, links, tags, devices, FROM, TO, 'hour', END);
    return {
      bounds: Object.fromEntries(asked),
      expected: rows.map((r) => r.expected_minutes),
    };
  }

  it('reads a replaced place up to it, and an old meter only up to its link', async () => {
    const got = await read(
      [link('10:00')],
      [place(tag(2, 'new'), tag(1, 'old'))],
      // the old meter was retired an hour after the change: it still counts up to the change only
      [meter('old', '11:00'), meter('new')],
    );
    expect(got.bounds).toEqual({
      1: { end: at('10:00') },
      2: { start: at('10:00'), end: END },
    });
  });

  it('expects minutes only up to it in the hour in which the meter changes', async () => {
    const got = await read(
      [link('12:05')],
      [place(tag(2, 'new'), tag(1, 'old'))],
      [meter('old', '12:05'), meter('new')],
    );
    expect(got.expected).toEqual(['20']);
  });

  it.each([
    ['with no saved change', []],
    ['beside a replaced place', [link('10:00')]],
  ] as const)('a meter retired earlier does not run on to it, %s', async (_name, links) => {
    const got = await read(
      [...links],
      [place(tag(3, 'early')), place(tag(4, 'late')), place(tag(5, 'on'))],
      [meter('early', '10:30'), meter('late', '14:00'), meter('on')],
    );
    expect(got.bounds).toEqual({ 3: { end: at('10:30') }, 4: { end: END }, 5: { end: END } });
  });
});
