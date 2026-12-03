import { describe, expect, it } from 'vitest';
import type { DashboardDoc, HierarchyResponse } from '@qtech-ems/contracts';
import '../gadgets/builtin';
import {
  addGadget,
  blankDashboard,
  getPath,
  moveGadget,
  newGadget,
  nextGadgetId,
  removeGadget,
  replaceGadget,
  selectionToSources,
  setPath,
  sourcesToSelection,
} from './docOps';

const doc = (): DashboardDoc => ({
  id: 'd',
  name: 'D',
  schemaVersion: 1,
  gadgets: ['a', 'b', 'c'].map((id) => ({
    id,
    type: 'kpi',
    title: id,
    span: 3,
    sources: [],
    period: 'last_7d',
    compare: 'none',
    options: {},
  })),
});
const ids = (d: DashboardDoc) => d.gadgets.map((g) => g.id).join('');

describe('dashboard doc operations', () => {
  it('moves gadgets up and down and stops at the ends', () => {
    expect(ids(moveGadget(doc(), 'b', -1))).toBe('bac');
    expect(ids(moveGadget(doc(), 'b', 1))).toBe('acb');
    expect(ids(moveGadget(doc(), 'a', -1))).toBe('abc');
    expect(ids(moveGadget(doc(), 'c', 1))).toBe('abc');
    expect(ids(moveGadget(doc(), 'zz', 1))).toBe('abc');
  });

  it('does not mutate its input', () => {
    const d = doc();
    moveGadget(d, 'a', 1);
    removeGadget(d, 'a');
    expect(ids(d)).toBe('abc');
  });

  it('adds, removes and replaces', () => {
    const d = doc();
    const g = newGadget(d, 'ranking');
    expect(g).toMatchObject({ id: 'g4', type: 'ranking', sources: [] });
    expect(g.span).toBeGreaterThan(0);
    expect(ids(addGadget(d, g))).toBe('abcg4');
    expect(ids(removeGadget(d, 'b'))).toBe('ac');
    expect(replaceGadget(d, { ...d.gadgets[1]!, title: 'New' }).gadgets[1]!.title).toBe('New');
  });

  it('picks gadget ids that are free', () => {
    const d = doc();
    d.gadgets[0]!.id = 'g4';
    expect(nextGadgetId(d)).toBe('g5');
    expect(nextGadgetId(blankDashboard())).toBe('g1');
  });

  it('maps sources to the picker selection and back', () => {
    const h = {
      nodes: [{ id: 'm1', kind: 'meter', deviceId: 'mtr-1' }],
      unassigned: [{ id: 'mtr-2', name: 'Two', enabled: true }],
      retired: [],
    } as unknown as HierarchyResponse;
    expect(
      sourcesToSelection(
        [
          { kind: 'node', id: 'area' },
          { kind: 'device', id: 'mtr-1' },
          { kind: 'device', id: 'mtr-2' },
        ],
        h,
      ),
    ).toEqual(['area', 'm1', 'unassigned:mtr-2']);
    expect(selectionToSources(['area', 'unassigned:mtr-2', 'retired:old'])).toEqual([
      { kind: 'node', id: 'area' },
      { kind: 'device', id: 'mtr-2' },
      { kind: 'node', id: 'old' },
    ]);
  });

  it('reads and writes dotted option paths without mutation', () => {
    const o = { a: { b: 1 }, c: 2 };
    expect(getPath(o, 'a.b')).toBe(1);
    expect(setPath(o, 'a.b', 5)).toEqual({ a: { b: 5 }, c: 2 });
    expect(setPath(o, 'x.y', 'v')).toEqual({ a: { b: 1 }, c: 2, x: { y: 'v' } });
    expect(setPath(o, 'a.b', undefined)).toEqual({ c: 2 });
    expect(o).toEqual({ a: { b: 1 }, c: 2 });
  });
});
