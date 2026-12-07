import { describe, expect, it } from 'vitest';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { resolveGadgetSources } from './registry';

describe('resolveGadgetSources: retired meters (owner decision 2026-12-04)', () => {
  const h = testHierarchy(); // m3 (device d3) is retired
  it('a gadget whose only source is a retired {kind:node} meter reads that meter on its own', () => {
    const r = resolveGadgetSources([{ kind: 'node', id: 'm3' }], h);
    expect(r.deviceIds).toEqual(['d3']);
    expect(r.groups![0]).toMatchObject({ mode: 'device', retiredDeviceIds: ['d3'] });
  });
  it('a retired device source stays readable', () => {
    expect(resolveGadgetSources([{ kind: 'device', id: 'd3' }], h).deviceIds).toEqual(['d3']);
  });
  it('inside several sources the retired node meter is excluded', () => {
    const r = resolveGadgetSources(
      [
        { kind: 'node', id: 'm1' },
        { kind: 'node', id: 'm3' },
      ],
      h,
    );
    expect(r.deviceIds).toEqual(['d1']);
    expect(r.groups![1]).toMatchObject({ mode: 'empty', retiredExcluded: true });
  });
  it('a node that contains a retired meter never counts it', () => {
    expect(resolveGadgetSources([{ kind: 'node', id: 'a' }], h).deviceIds).toEqual(['d1', 'd2']);
  });
});
