import { describe, expect, it } from 'vitest';
import { siteTotal } from './EnergyPage';

const n = (
  nodeId: string,
  parentId: string | null,
  kind: string,
  deviceId: string | null = null,
  isTotal = false,
) => ({
  nodeId,
  parentId,
  kind,
  deviceId,
  isTotal,
});

describe('siteTotal', () => {
  it('finds a Total directly under the site', () => {
    const nodes = [n('s', null, 'site'), n('m', 's', 'meter', 'd1', true)];
    expect(siteTotal(nodes, 's')?.nodeId).toBe('m');
  });
  it('finds the Total through supply -> transformer (raw parent ids)', () => {
    const nodes = [
      n('s', null, 'site'),
      n('sup', 's', 'supply'),
      n('tx', 'sup', 'transformer'),
      n('m', 'tx', 'meter', 'd1', true),
      n('a', 'tx', 'area'),
      n('am', 'a', 'meter', 'd2'),
    ];
    expect(siteTotal(nodes, 's')?.nodeId).toBe('m');
  });
  it('draws no single Total with two transformers, and none without a Total', () => {
    const two = [
      n('s', null, 'site'),
      n('sup', 's', 'supply'),
      n('t1', 'sup', 'transformer'),
      n('i1', 't1', 'meter', 'd1', true),
      n('t2', 'sup', 'transformer'),
      n('i2', 't2', 'meter', 'd2', true),
    ];
    expect(siteTotal(two, 's')).toBeNull();
    expect(siteTotal([n('s', null, 'site'), n('m', 's', 'meter', 'd1')], 's')).toBeNull();
  });
  it('never draws a retired Total or incomer', () => {
    const own = [n('s', null, 'site'), n('m', 's', 'meter', 'd1', true)];
    expect(siteTotal(own, 's', new Set(['d1']))).toBeNull();
    const nested = [
      n('s', null, 'site'),
      n('sup', 's', 'supply'),
      n('tx', 'sup', 'transformer'),
      n('m', 'tx', 'meter', 'd1', true),
      n('a', 'tx', 'meter', 'd2'),
    ];
    expect(siteTotal(nested, 's')?.nodeId).toBe('m');
    expect(siteTotal(nested, 's', new Set(['d1']))).toBeNull();
  });
});
