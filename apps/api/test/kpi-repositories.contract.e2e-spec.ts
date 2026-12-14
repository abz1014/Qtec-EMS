import { KpiGrainConflict, type KpiDenominatorRecord } from '../src/app-db/kpi.repositories';
import { ReportsCtx, reportsEngines } from './reports-engines';

/**
 * Contract for app.kpi_denominator (migration 0015, B5.2): the same assertions run on every engine (PostgreSQL always,
 * SQL Server with MSSQL_TEST_URL; REQUIRE_MSSQL=1 makes a missing URL fail).
 */
const ps = (iso: string) => new Date(iso);
const rec = (over: Partial<KpiDenominatorRecord> = {}): KpiDenominatorRecord => ({
  siteId: 's1',
  id: 'tonnes',
  periodStart: ps('2026-11-30T19:00:00.000Z'), // 2026-12-01 00:00 +05:00
  name: 'Production',
  unit: 'tonnes',
  periodGrain: 'month',
  value: 125.5,
  enteredBy: 'Ålice Ünï',
  enteredAt: ps('2026-12-02T08:00:00.000Z'),
  ...over,
});

describe.each(reportsEngines)('kpi repository contract: $name', ({ setup }) => {
  let c: ReportsCtx;
  beforeAll(async () => {
    c = await setup();
  });
  afterAll(async () => {
    await c?.teardown();
  });

  it('upserts by (site, id, period), lists by range and keeps instants and unicode', async () => {
    const dec = rec();
    const jan = rec({ periodStart: ps('2026-12-31T19:00:00.000Z'), value: 80 });
    const area = rec({
      id: 'area',
      name: 'Floor area',
      unit: 'm²',
      periodGrain: 'year',
      periodStart: ps('2025-12-31T19:00:00.000Z'),
      value: 1e12,
      enteredBy: null,
      enteredAt: null,
    });
    await c.kpi.apply([dec, jan, area], []);

    const all = await c.kpi.list('s1');
    expect(all.map((r) => [r.id, r.periodStart.toISOString()])).toEqual([
      ['area', '2025-12-31T19:00:00.000Z'],
      ['tonnes', '2026-11-30T19:00:00.000Z'],
      ['tonnes', '2026-12-31T19:00:00.000Z'],
    ]);
    expect(all[0]).toEqual(area);
    expect(all[1]).toEqual(dec);

    // from is inclusive, to is exclusive
    const onlyDec = await c.kpi.list('s1', dec.periodStart, jan.periodStart);
    expect(onlyDec.map((r) => r.id + r.value)).toEqual(['tonnes125.5']);
    expect(await c.kpi.list('s1', jan.periodStart)).toHaveLength(1);
    expect(await c.kpi.list('s1', undefined, dec.periodStart)).toHaveLength(1); // only the older year row
    expect(await c.kpi.list('other-site')).toEqual([]);

    // the same key again updates in place
    await c.kpi.apply([rec({ value: 130, name: 'Output', unit: 'kg', enteredBy: 'Bob' })], []);
    const after = await c.kpi.list('s1', dec.periodStart, jan.periodStart);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ value: 130, name: 'Output', unit: 'kg', enteredBy: 'Bob' });
    expect(await c.count('kpi_denominator')).toBe(3);
  });

  it('one period type per id: another grain for a stored id is refused and nothing is stored', async () => {
    const m = rec({ id: 'solo', name: 'Solo', periodGrain: 'month' });
    await c.kpi.apply([m], []);
    const yearRow = rec({
      id: 'solo',
      periodGrain: 'year',
      periodStart: ps('2025-12-31T19:00:00.000Z'),
    });
    const before = await c.dump('kpi_denominator');
    await expect(c.kpi.apply([rec({ id: 'fresh', value: 9 }), yearRow], [])).rejects.toThrow(
      KpiGrainConflict,
    );
    await expect(c.kpi.apply([yearRow], [])).rejects.toThrow(
      'Solo is entered per month; it cannot also have a year entry.',
    );
    expect(await c.dump('kpi_denominator')).toBe(before);
    // two grains for a new id in one call are refused too
    await expect(
      c.kpi.apply(
        [
          rec({ id: 'mix', periodGrain: 'day' }),
          rec({ id: 'mix', periodGrain: 'month', periodStart: ps('2026-12-31T19:00:00.000Z') }),
        ],
        [],
      ),
    ).rejects.toThrow(KpiGrainConflict);
    // the only row of an id may change its own grain; and removing first frees the id
    await c.kpi.apply([rec({ id: 'solo', periodGrain: 'year' })], []);
    await c.kpi.apply(
      [yearRow],
      [{ siteId: 's1', id: 'solo', periodStart: ps('2026-11-30T19:00:00.000Z') }],
    );
    expect((await c.kpi.list('s1')).filter((r) => r.id === 'solo')).toHaveLength(1);
  });

  it('two saves at once of a new id with different period types: exactly one succeeds', async () => {
    for (let round = 0; round < 5; round++) {
      const id = `race${round}`;
      const month = rec({ id, periodGrain: 'month' });
      const year = rec({ id, periodGrain: 'year', periodStart: ps('2025-12-31T19:00:00.000Z') });
      const r = await Promise.allSettled([c.kpi.apply([month], []), c.kpi.apply([year], [])]);
      expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect((await c.kpi.list('s1')).filter((x) => x.id === id)).toHaveLength(1);
    }
  });

  it('apply is one transaction: removes and upserts together; a failed upsert rolls everything back', async () => {
    const before = await c.dump('kpi_denominator');
    await expect(
      c.kpi.apply(
        [rec({ id: 'ok', value: 5 }), rec({ id: 'bad', value: 0 })], // value must be > 0
        [{ siteId: 's1', id: 'tonnes', periodStart: ps('2026-11-30T19:00:00.000Z') }],
      ),
    ).rejects.toThrow();
    expect(await c.dump('kpi_denominator')).toBe(before);

    await c.kpi.apply(
      [rec({ id: 'ok', value: 5 })],
      [{ siteId: 's1', id: 'tonnes', periodStart: ps('2026-11-30T19:00:00.000Z') }],
    );
    const ids = (await c.kpi.list('s1')).map((r) => `${r.id}@${r.periodStart.toISOString()}`);
    expect(ids).toContain('ok@2026-11-30T19:00:00.000Z');
    expect(ids).not.toContain('tonnes@2026-11-30T19:00:00.000Z');
    expect(ids).toContain('tonnes@2026-12-31T19:00:00.000Z');

    // a remove-only call, and a remove of a row that is not there
    await c.kpi.apply(
      [],
      [{ siteId: 's1', id: 'ok', periodStart: ps('2026-11-30T19:00:00.000Z') }],
    );
    await c.kpi.apply(
      [],
      [{ siteId: 's1', id: 'ghost', periodStart: ps('2020-01-01T00:00:00.000Z') }],
    );
    expect((await c.kpi.list('s1')).map((r) => r.id)).not.toContain('ok');
    await c.kpi.apply([], []); // nothing to do
  });

  it('the database refuses a bad grain, a non-positive value and a duplicate key', async () => {
    const row = {
      site_id: 's2',
      id: 'x',
      period_start: ps('2026-01-01T00:00:00.000Z'),
      name: 'X',
      unit: 'u',
      period_grain: 'day',
      value: 1,
    };
    await c.insertRaw('kpi_denominator', row);
    await expect(c.insertRaw('kpi_denominator', row)).rejects.toThrow(); // primary key
    await expect(
      c.insertRaw('kpi_denominator', { ...row, id: 'y', period_grain: 'week' }),
    ).rejects.toThrow();
    await expect(c.insertRaw('kpi_denominator', { ...row, id: 'z', value: 0 })).rejects.toThrow();
    await expect(c.insertRaw('kpi_denominator', { ...row, id: 'w', value: -2 })).rejects.toThrow();
  });

  it('entered_by is a label, not a key: it survives the deletion of any user', async () => {
    const u = (
      await c.users.create({
        username: 'dave',
        displayName: 'Dave',
        role: 'viewer',
        passwordHash: 'h',
      })
    ).id;
    await c.kpi.apply([rec({ id: 'by-dave', enteredBy: 'Dave' })], []);
    await c.removeUser(u);
    const r = (await c.kpi.list('s1')).find((x) => x.id === 'by-dave');
    expect(r?.enteredBy).toBe('Dave');
  });
});
