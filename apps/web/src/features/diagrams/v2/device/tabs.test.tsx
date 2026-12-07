import { describe, expect, it } from 'vitest';
import type { DeviceTag } from '@/shared/api/types';
import type { Readings } from '@/features/diagrams/device/readings';
import { phaseValues, thdState } from './tabs';

const r = (o: Record<string, number>): Readings =>
  Object.fromEntries(
    Object.entries(o).map(([k, value]) => [k, { value, quality: 0, time: 't', unit: null }]),
  );
const tag = (key: string): DeviceTag => ({ key, unit: null, is_counter: false });

describe('THD rule', () => {
  it('is Not measured (none) when the meter has no THD tags or values', () => {
    expect(thdState(r({ p_total: 1 }), [tag('p_total')])).toBe('none');
  });
  it('shows values when reported, unknown when only the tags exist', () => {
    expect(thdState(r({ thd_v_ln: 2.1 }), [tag('thd_v_ln')])).toBe('value');
    expect(thdState(r({}), [tag('thd_v_ln')])).toBe('unknown');
  });
});

describe('phaseValues', () => {
  it('derives L-L and neutral from phase values and gives nothing when offline', () => {
    const p = phaseValues(
      r({ v_an: 230, v_bn: 230, v_cn: 230, i_a: 100, i_b: 100, i_c: 100 }),
      true,
    );
    expect(p.vll[0]).toBeCloseTo(398.4, 0);
    expect(p.iN).toBeCloseTo(0, 5);
    expect(phaseValues(r({ v_an: 230 }), false).vln[0]).toBeNull();
  });
});

describe('L-L voltages', () => {
  it('a real v_ab wins over the calculated value and is not marked calculated', () => {
    const p = phaseValues(
      r({ v_an: 230, v_bn: 230, v_cn: 230, v_ab: 401.5, i_a: 1, i_b: 1, i_c: 1 }),
      true,
    );
    expect(p.vll[0]).toBe(401.5);
    expect(p.vllCalc).toEqual([false, true, true]);
  });
  it('marks the neutral current calculated only when i_n is absent', () => {
    const base = { i_a: 100, i_b: 90, i_c: 80 };
    expect(phaseValues(r(base), true).iNCalc).toBe(true);
    expect(phaseValues(r({ ...base, i_n: 12 }), true)).toMatchObject({ iN: 12, iNCalc: false });
  });
});
