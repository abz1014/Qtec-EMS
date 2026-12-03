import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { resolveGadgetSources } from './gadgets/registry';

const read = (f: string) =>
  JSON.parse(readFileSync(resolve(process.cwd(), '../../tools/demo', f), 'utf8'));

/** The demo seed (tools/demo): the shared Operations overview must agree with Plant Summary on the site total. */
describe('demo seed', () => {
  const seed = read('hierarchy.emssim.json');
  const hierarchy = {
    siteId: 'demo',
    revision: 1,
    nodes: seed.nodes.map((n: Record<string, unknown>) => ({
      deviceId: null,
      isTotal: false,
      sortOrder: 0,
      path: '',
      ...n,
    })),
    unassigned: [],
    retired: [],
  } as unknown as HierarchyResponse;
  const gadgets = read('shared-demo-dashboard.json').doc.gadgets as Array<{
    id: string;
    sources: never[];
  }>;

  it('Plant load and Energy today (no sources) read the site total meter only', () => {
    for (const id of ['load', 'energy']) {
      const g = gadgets.find((x) => x.id === id)!;
      expect(g.sources).toEqual([]);
      expect(resolveGadgetSources(g.sources, hierarchy).deviceIds).toEqual(['mtr-10']);
    }
  });
  it('Plant Summary reads that same total meter for the site', () => {
    expect(resolveGadgetSources([{ kind: 'node', id: 'site' }], hierarchy).deviceIds).toEqual([
      'mtr-10',
    ]);
  });
});
