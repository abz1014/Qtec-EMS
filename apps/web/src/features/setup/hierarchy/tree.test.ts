import { validateHierarchy } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import {
  addNode,
  breakerPlace,
  breakerProblems,
  canContain,
  childrenOf,
  diffNodes,
  moveBlocked,
  moveNode,
  newId,
  fromDocNodes,
  ratingProblems,
  setBreakerName,
  setIcon,
  setRating,
  setSupplyType,
  setWinding,
  takesIcon,
  takesRating,
  toEditNodes,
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

describe('supply, transformer, icon and ratings', () => {
  const base = [n('site', null, 'site'), n('sup', 'site', 'supply'), n('tx', 'sup', 'transformer')];
  it('offers supply under the site and transformer under a supply only', () => {
    expect(canContain(base[0], 'supply')).toBe(true);
    expect(canContain(base[1], 'transformer')).toBe(true);
    expect(canContain(base[1], 'meter')).toBe(false);
    expect(canContain(base[2], 'transformer')).toBe(false);
    expect(canContain(base[2], 'meter')).toBe(true);
    expect(canContain(base[2], 'feeder')).toBe(true);
    expect(canContain(base[0], 'transformer')).toBe(false);
  });
  it('rating fields and icons apply to the right kinds', () => {
    expect(takesRating('supply', 'ratingKv')).toBe(true);
    expect(takesRating('supply', 'ratingKva')).toBe(false);
    expect(takesRating('transformer', 'ratingKva')).toBe(true);
    expect(takesRating('meter', 'ratingKv')).toBe(false);
    expect(takesIcon('meter') && takesIcon('area') && takesIcon('feeder')).toBe(true);
    expect(takesIcon('transformer')).toBe(false);
  });
  it('setRating and setIcon set and clear values; clearing removes the key', () => {
    let nodes = setRating(base, 'tx', 'ratingKva', 1600);
    nodes = setRating(nodes, 'tx', 'ratingKv', 0.4);
    expect(nodes.find((x) => x.id === 'tx')).toMatchObject({ ratingKv: 0.4, ratingKva: 1600 });
    nodes = setRating(nodes, 'tx', 'ratingKva', undefined);
    expect('ratingKva' in nodes.find((x) => x.id === 'tx')!).toBe(false);
    nodes = setIcon([...nodes, n('a', 'tx', 'area')], 'a', 'pump');
    expect(nodes.find((x) => x.id === 'a')!.icon).toBe('pump');
    nodes = setIcon(nodes, 'a', undefined);
    expect('icon' in nodes.find((x) => x.id === 'a')!).toBe(false);
  });
  it('signature and diff see icon and rating edits', () => {
    const edited = setRating(base, 'sup', 'ratingKv', 11);
    expect(signature(edited)).not.toBe(signature(base));
    expect(diffNodes(edited, base).changed).toEqual(['sup']);
  });
  it('round trips through the document shape', () => {
    const nodes = setIcon(setRating(base, 'sup', 'ratingKv', 11), 'site', 'building');
    const doc = nodes.map((x) => ({ ...x }));
    expect(fromDocNodes(doc)).toEqual(nodes);
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
    const back = toEditNodes(nodes.map((x) => ({ ...x, path: `/${x.id}/`, depth: 0 })));
    expect(back).toEqual(nodes);
  });
  it('validation messages: rating on the wrong kind, zero, too large, bad nesting', () => {
    const bad = [
      ...setRating([n('site', null, 'site'), n('f', 'site', 'feeder')], 'f', 'ratingKv', 11),
      n('tx0', 'site', 'transformer'),
    ];
    const codes = validateHierarchy({ siteId: 's', nodes: bad }).map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['rating_not_allowed', 'bad_nesting']));
    const zero = setRating(base, 'sup', 'ratingKv', 0);
    expect(ratingProblems(zero)[0]!.message).toBe('Rating (kV) must be greater than 0');
    expect(ratingProblems(setRating(base, 'tx', 'ratingKva', 1e9))[0]!.message).toContain(
      'at most 10,000,000',
    );
    expect(ratingProblems(setRating(base, 'tx', 'ratingKva', 1600))).toEqual([]);
  });
});

describe('supply type (F-2)', () => {
  it('is kept through the editing model, the signature and the validator', () => {
    const doc = [n('site', null, 'site'), n('grid', 'site', 'supply', { supplyType: 'generator' })];
    const nodes = fromDocNodes(doc);
    expect(nodes.find((x) => x.id === 'grid')?.supplyType).toBe('generator');
    const solar = setSupplyType(nodes, 'grid', 'solar');
    expect(solar.find((x) => x.id === 'grid')?.supplyType).toBe('solar');
    expect(signature(solar)).not.toBe(signature(nodes));
    expect(validateHierarchy({ siteId: 's', nodes: solar })).toEqual([]);
    expect(
      'supplyType' in setSupplyType(solar, 'grid', undefined).find((x) => x.id === 'grid')!,
    ).toBe(false);
  });
  it('is refused on a node that is not a supply', () => {
    const bad = [n('site', null, 'site', { supplyType: 'solar' })];
    expect(validateHierarchy({ siteId: 's', nodes: bad }).map((i) => i.code)).toContain(
      'supply_type_not_allowed',
    );
  });
});

describe('breaker names and transformer windings', () => {
  const tree = [
    n('site', null, 'site'),
    n('grid', 'site', 'supply'),
    n('tx', 'grid', 'transformer'),
    n('a', 'tx', 'area'),
  ];
  const of = (nodes: EditNode[], id: string) => nodes.find((x) => x.id === id)!;

  it('keeps the name as typed, and blanks only removes the key', () => {
    let nodes = setBreakerName(tree, 'a', 'Q ');
    expect(of(nodes, 'a').breakerName).toBe('Q ');
    nodes = setBreakerName(nodes, 'a', 'Q 1');
    expect(of(nodes, 'a').breakerName).toBe('Q 1');
    for (const blank of ['', '   '])
      expect('breakerName' in of(setBreakerName(nodes, 'a', blank), 'a')).toBe(false);
  });

  it('sets and clears each winding on its own; clearing removes the key', () => {
    let nodes = setWinding(tree, 'tx', 'primaryWinding', 'delta');
    nodes = setWinding(nodes, 'tx', 'secondaryWinding', 'star');
    expect(of(nodes, 'tx')).toMatchObject({ primaryWinding: 'delta', secondaryWinding: 'star' });
    nodes = setWinding(nodes, 'tx', 'primaryWinding', undefined);
    expect('primaryWinding' in of(nodes, 'tx')).toBe(false);
    expect(of(nodes, 'tx').secondaryWinding).toBe('star');
  });

  it('round trips the document shapes and adds no keys where nothing is entered', () => {
    const nodes = setWinding(setBreakerName(tree, 'tx', 'Q1'), 'tx', 'primaryWinding', 'delta');
    expect(fromDocNodes(nodes.map((x) => ({ ...x })))).toEqual(nodes);
    const back = toEditNodes(nodes.map((x) => ({ ...x, path: `/${x.id}/`, depth: 0 })));
    expect(back).toStrictEqual(nodes);
    for (const key of ['breakerName', 'primaryWinding', 'secondaryWinding'])
      expect(key in of(back, 'a')).toBe(false);
  });

  it('signature and diff see each field, and compare a name trimmed', () => {
    const named = setBreakerName(tree, 'a', 'Q1');
    for (const edited of [
      named,
      setWinding(tree, 'tx', 'primaryWinding', 'star'),
      setWinding(tree, 'tx', 'secondaryWinding', 'star'),
    ]) {
      expect(signature(edited)).not.toBe(signature(tree));
      expect(diffNodes(edited, tree).changed).toHaveLength(1);
    }
    const padded = setBreakerName(tree, 'a', ' Q1 ');
    expect(signature(padded)).toBe(signature(named));
    expect(diffNodes(padded, named).changed).toEqual([]);
  });

  it('flags a name over 16 characters after trimming, and control characters', () => {
    expect(breakerProblems(tree)).toEqual([]);
    expect(breakerProblems(setBreakerName(tree, 'a', ` ${'x'.repeat(16)} `))).toEqual([]);
    expect(breakerProblems(setBreakerName(tree, 'a', 'x'.repeat(17)))).toEqual([
      { nodeId: 'a', message: 'Breaker name must be at most 16 characters' },
    ]);
    expect(breakerProblems(setBreakerName(tree, 'a', 'Q\t1'))).toEqual([
      { nodeId: 'a', message: 'Breaker name must not contain control characters' },
    ]);
  });

  it('a winding on another kind is a problem of the tree', () => {
    const bad = setWinding(tree, 'a', 'primaryWinding', 'star');
    expect(validateHierarchy({ siteId: 's', nodes: bad }).map((i) => i.code)).toEqual([
      'winding_not_allowed',
    ]);
  });

  const own = (nodes: EditNode[], id: string) => breakerPlace(nodes, id).own;
  const why = (nodes: EditNode[], id: string) => {
    const p = breakerPlace(nodes, id);
    return p.own ? null : p.why;
  };

  it('area, feeder, meter and transformer draw their own breaker; a total meter does not', () => {
    const nodes = [
      ...tree,
      n('f', 'a', 'feeder'),
      n('m', 'f', 'meter', { deviceId: 'd1' }),
      n('t', 'f', 'meter', { deviceId: 'd2', isTotal: true }),
    ];
    for (const id of ['tx', 'a', 'f', 'm']) expect(own(nodes, id), id).toBe(true);
    expect(why(nodes, 't')).toMatch(/parent has it/);
  });

  it('a supply draws its own breaker only while it has no transformer', () => {
    expect(why(tree, 'grid')).toMatch(/on its transformer/);
    expect(own([...tree, n('gen', 'site', 'supply')], 'gen')).toBe(true);
  });

  it('the site root draws the incomer only with no supply, or beside transformers', () => {
    expect(own([n('site', null, 'site')], 'site')).toBe(true);
    expect(own([n('site', null, 'site'), n('a', 'site', 'area')], 'site')).toBe(true);
    // every supply has a transformer, nothing else under the site
    expect(why(tree, 'site')).toMatch(/on the transformer/);
    expect(own([...tree, n('yard', 'site', 'area')], 'site')).toBe(true);
    // one supply without a transformer: the incomer is named there, whatever else the site has
    const bare = [...tree, n('gen', 'site', 'supply'), n('yard', 'site', 'area')];
    expect(why(bare, 'site')).toMatch(/on the supply/);
  });
});
