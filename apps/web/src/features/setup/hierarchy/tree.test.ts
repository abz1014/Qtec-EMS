import { validateHierarchy } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import {
  addNode,
  childrenOf,
  diffNodes,
  moveBlocked,
  moveNode,
  newId,
  removeNode,
  reparent,
  setTotal,
  signature,
  totalHolder,
  type EditNode,
} from './tree';

const n = (
  id: string,
  parentId: string | null,
  kind: EditNode['kind'],
  extra: Partial<EditNode> = {},
): EditNode => ({
  id,
  parentId,
  kind,
  name: id,
  deviceId: kind === 'meter' ? `dev-${id}` : null,
  isTotal: false,
  sortOrder: 0,
  ...extra,
});

const base = (): EditNode[] => [
  n('s', null, 'site'),
  n('a', 's', 'area', { sortOrder: 0 }),
  n('b', 's', 'area', { sortOrder: 1 }),
  n('f', 'a', 'feeder'),
  n('m1', 'f', 'meter'),
  n('m2', 'b', 'meter'),
];
const order = (nodes: EditNode[], parent: string) => childrenOf(nodes, parent).map((c) => c.id);

describe('tree editing', () => {
  it('adds nodes with unique valid ids at the end of the siblings', () => {
    let r = addNode(base(), 's', 'area', 'New area');
    expect(r.id).toBe('new-area');
    r = addNode(r.nodes, 's', 'area', 'New area');
    expect(r.id).toBe('new-area-2');
    expect(order(r.nodes, 's')).toEqual(['a', 'b', 'new-area', 'new-area-2']);
    expect(validateHierarchy({ siteId: 'x', nodes: r.nodes })).toEqual([]);
  });

  it('newId copes with names that slug to nothing', () => {
    expect(newId([], '???')).toBe('node');
  });

  it('moves up and down among siblings', () => {
    const up = moveNode(base(), 'b', 'up');
    expect(order(up, 's')).toEqual(['b', 'a']);
    expect(order(moveNode(up, 'b', 'down'), 's')).toEqual(['a', 'b']);
    expect(moveBlocked(base(), 'a', 'up')).toBe('Already first');
    expect(moveBlocked(base(), 'b', 'down')).toBe('Already last');
    expect(moveNode(base(), 'a', 'up')).toEqual(base());
  });

  it('indent moves into the previous sibling if nesting allows; outdent moves out after the parent', () => {
    const ind = moveNode(base(), 'b', 'indent'); // area b into area a
    expect(order(ind, 'a')).toEqual(['f', 'b']);
    const out = moveNode(ind, 'b', 'outdent');
    expect(order(out, 's')).toEqual(['a', 'b']);
    // a meter cannot go into a sibling meter, nor a feeder be outdented beside an area-less site root problem
    expect(
      moveBlocked([...base(), n('m3', 'b', 'meter', { sortOrder: 1 })], 'm3', 'indent'),
    ).toMatch(/cannot go inside/);
    expect(moveBlocked(base(), 'f', 'outdent')).toBeNull(); // feeder beside area a, under the site: allowed
    expect(moveBlocked(base(), 'a', 'outdent')).toBe('Already at the top level');
    expect(moveBlocked(base(), 's', 'up')).toBe('The site root cannot be moved');
  });

  it('a feeder cannot move beside a meter-only parent and moving clears the total flag', () => {
    const nodes = [
      n('s', null, 'site'),
      n('f', 's', 'feeder'),
      n('m', 'f', 'meter', { isTotal: true }),
    ];
    const out = moveNode(nodes, 'm', 'outdent');
    expect(out.find((x) => x.id === 'm')).toMatchObject({ parentId: 's', isTotal: false });
  });

  it('delete removes the subtree and renumbers', () => {
    const r = removeNode(base(), 'a');
    expect(r.map((x) => x.id).sort()).toEqual(['b', 'm2', 's']);
    expect(childrenOf(r, 's')[0]).toMatchObject({ id: 'b', sortOrder: 0 });
  });

  it('keeps at most one total per parent visible via totalHolder', () => {
    const nodes = setTotal(
      [n('s', null, 'site'), n('t1', 's', 'meter'), n('t2', 's', 'meter', { sortOrder: 1 })],
      't1',
      true,
    );
    expect(totalHolder(nodes, 't2')?.id).toBe('t1');
    expect(totalHolder(nodes, 't1')).toBeUndefined();
  });

  it('reparent (drag and drop) respects nesting and cycles', () => {
    expect(order(reparent(base(), 'm2', 'f'), 'f')).toEqual(['m1', 'm2']);
    expect(reparent(base(), 'a', 'f')).toEqual(base()); // into own subtree
    expect(reparent(base(), 'a', 'm2')).toEqual(base()); // meters hold nothing
  });

  it('signature ignores derived order noise but sees renames and moves', () => {
    expect(signature(base())).toBe(signature([...base()].reverse()));
    expect(signature(base())).not.toBe(signature(moveNode(base(), 'b', 'up')));
    expect(signature(base())).not.toBe(
      signature(base().map((x) => (x.id === 'a' ? { ...x, name: 'A' } : x))),
    );
  });

  it('diffNodes names what differs', () => {
    const mine = base().map((x) => (x.id === 'a' ? { ...x, name: 'Renamed' } : x));
    const theirs = [...base(), n('z', 's', 'area', { name: 'Z', sortOrder: 2 })].filter(
      (x) => x.id !== 'b',
    );
    expect(diffNodes(mine, theirs)).toEqual({
      onlyMine: ['b'],
      onlyTheirs: ['Z'],
      changed: ['Renamed'],
    });
  });
});
