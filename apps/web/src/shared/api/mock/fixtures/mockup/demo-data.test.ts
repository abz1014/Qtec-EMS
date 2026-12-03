import { describe, expect, it } from 'vitest';
import {
  MOCKUP_MAIN,
  MOCKUP_NOW,
  MOCKUP_START,
  createMockupData,
  getMockupData,
} from './demo-data';

const U = Date.UTC;
const D = getMockupData();
const close = (a: number, b: number) =>
  expect(Math.abs(a - b)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(b)));

describe('mockup fixture: ported selfCheck()', () => {
  it('every mockup self-check assertion passes', () => {
    const r = D.selfCheck();
    const failed = r.details.filter((x) => !x.ok);
    expect(failed).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.details.length).toBeGreaterThan(20);
  });
});

describe('mockup fixture: hierarchy', () => {
  it('has m01 incomer, four areas, m06 offline and m12 retired', () => {
    expect(D.nodes[MOCKUP_MAIN]).toMatchObject({ isTotal: true, type: 'incomer' });
    expect(D.nodes[MOCKUP_MAIN]!.children).toEqual(['area-a', 'area-b', 'utilities', 'warehouse']);
    expect(D.nodes.m06!.offline).toBe(true);
    expect(D.nodes.m12!.retired).toBe(true);
    expect(D.live('m06')!.online).toBe(false);
  });
});

describe('mockup fixture: data rules', () => {
  const a0 = MOCKUP_START;
  const a1 = MOCKUP_NOW;
  const T = (s: Parameters<typeof D.energy>[0]) => D.energy(s, a0, a1, 'total');

  it('children sum to at most the incomer (unmetered never negative), loss 3-5 %', () => {
    const hours = D.energy(MOCKUP_MAIN, a0, a1, 'hour');
    const kids = D.energy(['area-a', 'area-b', 'utilities', 'warehouse'], a0, a1, 'hour');
    expect(hours).toHaveLength(D.HOURS);
    let minLoss = 1;
    let maxLoss = 0;
    for (let i = 0; i < hours.length; i++) {
      const incomer = hours[i]!.v!;
      const sum = kids[i]!.v!;
      expect(incomer - sum).toBeGreaterThanOrEqual(0);
      const loss = incomer / sum - 1;
      minLoss = Math.min(minLoss, loss);
      maxLoss = Math.max(maxLoss, loss);
    }
    expect(minLoss).toBeGreaterThanOrEqual(0.0299);
    expect(maxLoss).toBeLessThanOrEqual(0.0501);
    // areas themselves equal the sum of their leaves
    close(T('area-b'), T(['m04', 'm05', 'm06']));
  });

  it('empty selection means the site total, never the sum of meters', () => {
    for (const empty of [null, undefined, [] as string[]]) {
      expect(D.resolve(empty)).toEqual([MOCKUP_MAIN]);
      close(T(empty), T(MOCKUP_MAIN));
    }
    const leafSum = D.leafMeterIds().reduce((a, l) => a + T(l), 0);
    expect(T(null)).toBeGreaterThan(leafSum);
  });

  it('ancestor wins over its descendants', () => {
    expect(D.resolve(['m02', 'area-a'])).toEqual(['area-a']);
    expect(D.resolve(['m02', 'area-a', 'm02'])).toEqual(['area-a']);
    close(T(['area-a', 'm02']), T('area-a'));
    close(T([MOCKUP_MAIN, 'm07', 'utilities']), T(MOCKUP_MAIN));
    close(T(['m02', 'm03']), T('m02') + T('m03'));
  });

  it('retired meters are never counted', () => {
    expect(D.allMeters().some((m) => m.retired)).toBe(true);
    expect(D.meters().some((m) => m.retired)).toBe(false);
    expect(D.meters()).toHaveLength(D.allMeters().length - 1);
    expect(D.resolve(['m12'])).toEqual([]);
    expect(T(['m12'])).toBe(0);
    expect(D.leafIdsOf('utilities')).toEqual(['m07', 'm08', 'm09']);
    expect(D.leafMeterIds()).not.toContain('m12');
    expect(D.live('m12')).toBeNull();
    close(T(['m12', 'm02']), T('m02'));
    expect(D.health()).toBe(91);
  });

  it('drops non-metered nodes (utility, transformer) from a selection', () => {
    expect(D.resolve(['utility'])).toEqual([]);
    expect(D.resolve(['xfmr', 'm02'])).toEqual(['m02']);
    expect(T(['utility', 'xfmr'])).toBe(0);
    expect(D.resolve(['nope'])).toEqual([]);
  });

  it('annual period runs Jan-Dec with December partial', () => {
    const months = D.energy(MOCKUP_MAIN, U(2026, 0, 1), U(2027, 0, 1), 'month');
    expect(months.map((m) => m.label)).toEqual([
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ]);
    const dec = months[11]!;
    // 03 Dec 00:00 .. 14:00 plus 1-2 Dec = 2 days 14 h of data, never a full month
    expect(dec.v).toBeGreaterThan(0);
    expect(dec.v!).toBeLessThan(months[10]!.v! * 0.2);
    close(
      months.reduce((a, m) => a + (m.v ?? 0), 0),
      D.energy(MOCKUP_MAIN, U(2026, 0, 1), U(2027, 0, 1), 'total'),
    );
    // a bin entirely in the future has no data
    expect(D.energy(MOCKUP_MAIN, U(2026, 11, 10), U(2026, 11, 11), 'day')[0]!.v).toBeNull();
  });
});

describe('mockup fixture: determinism and golden values (from demo-data.js, seed 20261203)', () => {
  it('two instances are identical', () => {
    const other = createMockupData();
    expect(other.energy(null, U(2026, 10, 1), U(2026, 11, 1), 'total')).toBe(
      D.energy(null, U(2026, 10, 1), U(2026, 11, 1), 'total'),
    );
  });

  it('matches the mockup spot values', () => {
    close(D.energy('m01', U(2026, 11, 2), U(2026, 11, 3), 'total'), 14789.305378317833);
    close(D.energy(null, U(2026, 10, 1), U(2026, 11, 1), 'total'), 395490.3617882617);
    close(D.energy(null, U(2026, 0, 1), U(2027, 0, 1), 'total'), 4848371.03077565);
    close(D.energy('area-a', U(2026, 10, 26), U(2026, 11, 3), 'total'), 25574.44064417435);
    close(D.kvarh('m01', U(2026, 10, 1), U(2026, 11, 1), 'total'), 217978.0550134303);
    close(D.carbon(null, U(2026, 0, 1), U(2027, 0, 1), 'total'), 1939.3484123102603);
    const cost = D.cost('m01', U(2026, 10, 1), U(2026, 11, 1), 'total');
    close(cost.total, 14684629.079526624);
    close(cost.peak, 3188128.2017742675);
    close(cost.mdi, 1179104.4824005805);
    const pk = D.peakDemand('m01', U(2026, 10, 1), U(2026, 11, 1), 'total');
    close(pk.v!, 943.2835859204645);
    expect(pk.at).toBe(1793890800000);
    const live = D.live('m02', 0, U(2026, 11, 3, 9))!;
    close(live.kW, 125.62703151189794);
    close(live.PF, 0.8858526563458144);
    expect(D.activeCounts()).toEqual({ H: 2, M: 2, L: 2 });
    expect(D.alarms()).toHaveLength(45);
    expect(D.alarms({ limit: 1 })[0]).toMatchObject({
      id: 'A-1045',
      meterId: 'm05',
      priority: 'M',
    });
  });
});
