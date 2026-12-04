import { describe, expect, it } from 'vitest';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { resolveGadgetSources } from './registry';

describe('resolveGadgetSources: retired meters (owner decision 2026-12-04)', () => {
  const h = testHierarchy(); // d3 is retired
  it('a retired device source reads nothing', () => {
    const r = resolveGadgetSources([{ kind: 'device', id: 'd3' }], h);
    expect(r.deviceIds).toEqual([]);
    expect(r.groups![0]).toMatchObject({ deviceIds: [], meterCount: 0 });
  });
  it('a live device source and a node that contains a retired meter are unchanged', () => {
    expect(resolveGadgetSources([{ kind: 'device', id: 'd1' }], h).deviceIds).toEqual(['d1']);
    expect(resolveGadgetSources([{ kind: 'node', id: 'a' }], h).deviceIds).toEqual(['d1', 'd2']);
  });
});
