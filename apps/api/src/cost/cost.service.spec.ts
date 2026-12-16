import { CostService, pickDemandKw, toKw } from './cost.service';

describe('toKw', () => {
  it('converts W, kW, MW; no unit is kW; others are null', () => {
    expect(toKw(1500, 'W')).toBe(1.5);
    expect(toKw(2, 'kW')).toBe(2);
    expect(toKw(2, 'MW')).toBe(2000);
    expect(toKw(7, null)).toBe(7);
    expect(toKw(7, 'kVA')).toBeNull();
  });
});

describe('pickDemandKw', () => {
  it('prefers p_dmd_present, then p_dmd_peak, then p_total', () => {
    const e = [
      { key: 'p_total', unit: 'kW', max: 3 },
      { key: 'p_dmd_peak', unit: 'kW', max: 2 },
      { key: 'p_dmd_present', unit: 'kW', max: 1 },
    ];
    expect(pickDemandKw(e).kw).toBe(1);
    expect(pickDemandKw(e.slice(0, 2)).kw).toBe(2);
    expect(pickDemandKw(e.slice(0, 1)).kw).toBe(3);
  });
  it('skips a key without a maximum', () => {
    expect(
      pickDemandKw([
        { key: 'p_dmd_present', unit: 'kW', max: null },
        { key: 'p_dmd_peak', unit: 'W', max: 4000 },
      ]).kw,
    ).toBe(4);
  });
  it('an unsupported unit falls through to the next key and is reported', () => {
    const r = pickDemandKw([
      { key: 'p_dmd_present', unit: 'kVA', max: 9 },
      { key: 'p_total', unit: 'W', max: 2000 },
    ]);
    expect(r.kw).toBe(2);
    expect(r.badUnits).toHaveLength(1);
  });
  it('nothing usable gives null', () => {
    expect(pickDemandKw([]).kw).toBeNull();
  });
});

describe('CostService: B-2 partial total', () => {
  const T0 = Date.parse('2026-12-01T00:00:00+05:00');
  const bucket = (wh: string | null) => ({
    ts: new Date(T0).toISOString(),
    energy: wh,
    energyKwh: wh === null ? undefined : Number(wh) / 1000,
    nOk: 60,
    nGap: 0,
    nReset: 0,
    minutes: 60,
    expectedMinutes: 60,
    complete: true,
  });
  const node = (
    id: string,
    parentId: string | null,
    kind: string,
    name: string,
    deviceId: string | null,
  ) => ({
    id,
    parentId,
    kind,
    name,
    deviceId,
    isTotal: false,
  });
  const make = () => {
    const nodes = [
      node('s', null, 'site', 'Site', null),
      node('a', 's', 'meter', 'Feeder A', 'd-a'),
      node('c', 's', 'meter', 'Feeder C', 'd-c'),
    ];
    const settings = {
      get: async () => ({
        schemaVersion: 1,
        currency: 'PKR',
        peakWindows: [],
        peakRatePerKwh: null,
        offPeakRatePerKwh: 10,
        mdiRatePerKw: null,
        fixedChargePerMonth: null,
      }),
    };
    const hierarchy = {
      resolveSite: async () => 's1',
      get: async () => ({ nodes, retired: [] }),
    };
    const energy = {
      nodeEnergy: async (q: { deviceIds: string[] }) => ({
        warnings: [],
        devices: [
          {
            deviceId: q.deviceIds[0],
            series: [bucket(q.deviceIds[0] === 'd-a' ? '1000' : null)],
          },
        ],
      }),
    };
    return new CostService(settings as never, hierarchy as never, energy as never, {} as never);
  };
  const q = {
    nodeIds: ['a', 'c'],
    from: new Date(T0),
    to: new Date(T0 + 3_600_000),
    grain: 'day' as const,
  };

  it('names the meter without energy next to the total; the cost of the others is unchanged', async () => {
    const r = await make().cost(q as never);
    expect(r.warnings).toContain('The total is partial: data from 1 of 2 meters (Feeder C).');
    expect(r.warnings.join(' ')).toContain('incomplete');
  });
  it('has no such note when every meter has data', async () => {
    const r = await make().cost({ ...q, nodeIds: ['a'] } as never);
    expect(r.warnings.join(' ')).not.toContain('data from');
  });
});
