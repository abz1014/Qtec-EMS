import { layoutHierarchy, type HierarchyDoc } from '@qtech-ems/contracts';
import { json, type MockHandler } from '../../../../handlers/types';
import { fixtureFlag } from '../fxCommon';
import { fixtureHierarchy } from '../hierarchy';
import { fixtureHierarchyDoc } from '../topology';

/** Second transformer of the two-transformer demo: it feeds the Utilities and Warehouse areas (no incomer meter). */
export const TWO_XFMR_ID = 'xfmr2';

/**
 * The fixture tree with a second transformer under the utility; the two areas it feeds move onto it. Layout demo
 * only: the incomer meter of the demo plant still measures the whole plant, so the utility total double counts.
 */
export function twoTransformerDoc(): HierarchyDoc {
  const doc = fixtureHierarchyDoc();
  const moved = new Set(['utilities', 'warehouse']);
  const nodes = doc.nodes.map((n) => (moved.has(n.id) ? { ...n, parentId: TWO_XFMR_ID } : n));
  const i = nodes.findIndex((n) => n.id === 'xfmr');
  nodes.splice(i + 1, 0, {
    id: TWO_XFMR_ID,
    parentId: 'utility',
    kind: 'transformer',
    name: 'Transformer 2 11/0.4 kV',
    deviceId: null,
    isTotal: false,
    ratingKv: 0.4,
    ratingKva: 1250,
  });
  return { ...doc, nodes };
}

/**
 * Fixture-mode override slot (G1). `?fixtureTransformers=2` answers GET /hierarchy with a second transformer so the
 * one-line diagram's two-branch layout can be checked in the browser. Everything else passes on.
 */
export const g1Handler: MockHandler = (ctx) => {
  if (ctx.method !== 'GET' || ctx.path !== '/hierarchy') return undefined;
  if (fixtureFlag('fixtureTransformers', ctx) !== '2') return undefined;
  return json({ ...fixtureHierarchy(), nodes: layoutHierarchy(twoTransformerDoc().nodes) });
};
