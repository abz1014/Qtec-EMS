import { describe, expect, it } from 'vitest';
import {
  axisTitle,
  groupOf,
  drawnMeterIds,
  MAX_SERIES,
  METER_PRESETS,
  paramGroups,
  planAxes,
  planSeries,
  presetTags,
  SITE_PRESETS,
  splitEnergy,
  type EntityIn,
} from './model';

const tag = (key: string, unit: string | null = null) => ({ key, unit });
const ent = (id: string, kind: 'device' | 'node' = 'device'): EntityIn => ({
  key: `${kind}:${id}`,
  name: id.toUpperCase(),
  kind,
  id,
  deviceId: id,
});

describe('drawnMeterIds', () => {
  it('keeps the first 8 distinct meters, in order', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `d${i + 1}`);
    expect(drawnMeterIds([...ids, 'd1'])).toEqual(ids.slice(0, 8));
    expect(drawnMeterIds(['a', 'a', 'b'])).toEqual(['a', 'b']);
  });
});

describe('groupOf', () => {
  it('places every tag by its key, so any template lands somewhere', () => {
    expect(groupOf('v_an')).toBe('voltage');
    expect(groupOf('v_ll_avg')).toBe('voltage');
    expect(groupOf('i_n')).toBe('current');
    expect(groupOf('p_total')).toBe('power');
    expect(groupOf('q_total')).toBe('power');
    expect(groupOf('pf_total')).toBe('pf');
    expect(groupOf('freq')).toBe('frequency');
    expect(groupOf('p_dmd_present')).toBe('demand');
    expect(groupOf('e_act_del')).toBe('energy');
    expect(groupOf('thd_v_ln')).toBe('thd');
    expect(groupOf('~v_unbalance')).toBe('unbalance');
    expect(groupOf('temp_oil')).toBe('other');
  });
});

describe('paramGroups: only what the meters report', () => {
  const four = [
    tag('v_an', 'V'),
    tag('v_bn', 'V'),
    tag('v_cn', 'V'),
    tag('v_ab', 'V'),
    tag('p_total', 'kW'),
    tag('p_a', 'kW'),
    tag('i_a', 'A'),
    tag('i_b', 'A'),
    tag('i_c', 'A'),
    tag('e_act_del', 'Wh'),
    tag('e_react_del', 'VARh'),
  ];
  it('lists groups in order, leaves empty ones out and adds unbalance only when the phases exist', () => {
    const g = paramGroups(four, 1, false);
    expect(g.map((x) => x.id)).toEqual(['voltage', 'current', 'power', 'energy', 'unbalance']);
    expect(g.find((x) => x.id === 'unbalance')!.tags.map((t) => t.key)).toEqual([
      '~i_unbalance',
      '~v_unbalance',
    ]);
    // no phase currents: no current unbalance
    const noI = paramGroups(
      four.filter((t) => !t.key.startsWith('i_')),
      1,
      false,
    );
    expect(noI.find((x) => x.id === 'unbalance')!.tags.map((t) => t.key)).toEqual(['~v_unbalance']);
  });
  it('labels come from TAG_LABELS, units from the meter', () => {
    const t = paramGroups(four, 1, false)[0]!.tags.find((x) => x.key === 'v_an')!;
    expect(t).toMatchObject({ label: 'Voltage L1-N', unit: 'V' });
  });
  it('lists the energy counters but only draws the active-energy one', () => {
    const e = paramGroups(four, 1, false).find((x) => x.id === 'energy')!;
    expect(e.tags.find((t) => t.key === 'e_act_del')!.disabledReason).toBeUndefined();
    expect(e.tags.find((t) => t.key === 'e_react_del')!.disabledReason).toMatch(/not drawn/i);
  });
  it('three-wire meters: no L-N voltage, no per-phase power, no voltage unbalance; L-L and currents stay', () => {
    const keys = paramGroups(four, 1, true).flatMap((g) => g.tags.map((t) => t.key));
    expect(keys).not.toContain('v_an');
    expect(keys).not.toContain('p_a');
    expect(keys).not.toContain('~v_unbalance');
    expect(keys).toEqual(expect.arrayContaining(['v_ab', 'p_total', 'i_a', '~i_unbalance']));
  });
  it('a tag that only some of the meters report says how many', () => {
    const g = paramGroups([{ key: 'freq', unit: 'Hz', count: 1 }], 3, false);
    expect(g[0]!.tags[0]!.count).toBe(1);
  });
  it('an unknown tag is kept, under Other', () => {
    expect(paramGroups([tag('temp_oil', 'C')], 1, false).map((g) => g.id)).toEqual(['other']);
  });
});

describe('presets', () => {
  it('meter presets are the nine of the owner decision, site presets the three', () => {
    expect(METER_PRESETS.map((p) => p.label)).toEqual([
      'Load (kW)',
      'Voltages L-N',
      'Voltages L-L',
      'Current per Phase',
      'PF & Reactive',
      'Demand',
      'Energy',
      'Power Quality',
      'Frequency',
    ]);
    expect(SITE_PRESETS.map((p) => p.label)).toEqual([
      'Site Load',
      'Demand vs MDI',
      'Energy by Meter',
    ]);
  });
  it('a preset ticks only tags the meter has; Power Quality falls back from L-N THD to L-L THD', () => {
    const pq = METER_PRESETS.find((p) => p.id === 'pq')!;
    expect(presetTags(pq, new Set(['thd_v_ll', 'thd_i_a', '~v_unbalance']))).toEqual([
      'thd_v_ll',
      'thd_i_a',
      '~v_unbalance',
    ]);
    expect(presetTags(pq, new Set(['thd_v_ln', 'thd_v_ll']))).toEqual(['thd_v_ln']);
    expect(presetTags(pq, new Set())).toEqual([]);
  });
  it('Current per Phase includes the neutral only when the meter has it', () => {
    const cur = METER_PRESETS.find((p) => p.id === 'current')!;
    expect(presetTags(cur, new Set(['i_a', 'i_b', 'i_c']))).toEqual(['i_a', 'i_b', 'i_c']);
    expect(presetTags(cur, new Set(['i_a', 'i_b', 'i_c', 'i_n']))).toEqual([
      'i_a',
      'i_b',
      'i_c',
      'i_n',
    ]);
  });
});

describe('planSeries', () => {
  it('one series per meter and tag, named by tag for one meter and by meter and tag for several', () => {
    const one = planSeries([ent('m1')], ['p_total', 'q_total'], new Map());
    expect(one.series.map((s) => s.name)).toEqual(['Active power total', 'Reactive power total']);
    expect(one.series.map((s) => s.param)).toEqual(['dev:m1:p_total', 'dev:m1:q_total']);
    const two = planSeries([ent('m1'), ent('site', 'node')], ['p_total'], new Map());
    expect(two.series.map((s) => s.name)).toEqual([
      'M1 - Active power total',
      'SITE - Active power total',
    ]);
    expect(two.series[1]!.param).toBe('node:site:p_total');
  });
  it(`caps at ${MAX_SERIES} and says how many were cut`, () => {
    const tags = ['p_total', 'q_total', 's_total', 'i_a', 'i_b', 'i_c'];
    const plan = planSeries([ent('a'), ent('b'), ent('c')], tags, new Map());
    expect(plan.series).toHaveLength(MAX_SERIES);
    expect(plan.cut).toBe(18 - MAX_SERIES);
    const fits = planSeries([ent('a')], tags, new Map());
    expect(fits.cut).toBe(0);
  });
  it('a three-wire meter gets no L-N voltage and no per-phase power series, the four-wire one does', () => {
    const w = new Map<string, 3 | 4>([['a', 3]]);
    const plan = planSeries([ent('a'), ent('b')], ['v_an', 'p_total', 'p_a'], w);
    expect(plan.series.map((s) => s.key)).toEqual([
      'device:a|p_total',
      'device:b|v_an',
      'device:b|p_total',
      'device:b|p_a',
    ]);
    expect(plan.skippedThreeWire).toBe(2);
  });
});

describe('planAxes', () => {
  it('one unit: one axis', () => {
    expect(planAxes(['V', 'V', 'V'])).toEqual({ kind: 'axes', units: ['V'], axisOf: [0, 0, 0] });
  });
  it('two units: left and right, by first appearance', () => {
    expect(planAxes(['kW', 'kvar', 'kW'])).toEqual({
      kind: 'axes',
      units: ['kW', 'kvar'],
      axisOf: [0, 1, 0],
    });
  });
  it('a series without a unit (power factor) is its own unit', () => {
    expect(planAxes([null, 'kvar'])).toEqual({ kind: 'axes', units: ['', 'kvar'], axisOf: [0, 1] });
    expect(axisTitle('', 'Power factor total')).toBe('Power factor total');
    expect(axisTitle('kvar', 'x')).toBe('kvar');
  });
  it('three or more units: nothing is drawn (stacked charts come in Part 2)', () => {
    expect(planAxes(['V', 'A', 'kW'])).toEqual({ kind: 'many', units: ['V', 'A', 'kW'] });
  });
  it('nothing: none', () => {
    expect(planAxes([])).toEqual({ kind: 'none' });
  });
});

describe('splitEnergy', () => {
  it('separates energy counters from analog tags', () => {
    expect(splitEnergy(['p_total', 'e_act_del', 'freq'])).toEqual({
      analog: ['p_total', 'freq'],
      energy: ['e_act_del'],
    });
  });
});
