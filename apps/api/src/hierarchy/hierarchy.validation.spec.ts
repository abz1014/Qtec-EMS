import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  HierarchyDocSchema,
  HierarchyIssueCode,
  HierarchyNodeInput,
  layoutHierarchy,
  validateHierarchy,
} from '@qtech-ems/contracts';
import { parseIfMatch } from './hierarchy.service';

const n = (
  id: string,
  parentId: string | null,
  kind: HierarchyNodeInput['kind'],
  extra: Partial<HierarchyNodeInput> = {},
): HierarchyNodeInput => ({ id, parentId, kind, name: id.toUpperCase(), ...extra });

const devices = new Map([
  ['d1', { siteId: 's1' }],
  ['d2', { siteId: 's1' }],
  ['d3', { siteId: 's1' }],
  ['x1', { siteId: 'other' }],
]);

const valid: HierarchyNodeInput[] = [
  n('s1', null, 'site'),
  n('inc', 's1', 'meter', { deviceId: 'd1', isTotal: true }),
  n('prod', 's1', 'area'),
  n('f1', 'prod', 'feeder'),
  n('m2', 'f1', 'meter', { deviceId: 'd2' }),
  n('m3', 'prod', 'meter', { deviceId: 'd3' }),
];

const codes = (nodes: HierarchyNodeInput[], withDevices = true): HierarchyIssueCode[] =>
  validateHierarchy({ siteId: 's1', nodes }, withDevices ? { devices } : {}).map((i) => i.code);

describe('validateHierarchy', () => {
  it('accepts a valid tree, and an empty one only reports the missing root', () => {
    expect(codes(valid)).toEqual([]);
    expect(codes([])).toEqual(['no_root']);
  });

  it('single root per site', () => {
    expect(codes([n('a', null, 'site'), n('b', null, 'site')])).toEqual(['multiple_roots']);
    expect(codes([n('a', null, 'area')])).toEqual(expect.arrayContaining(['no_root', 'orphan']));
    expect(codes([n('a', null, 'site'), n('b', 'a', 'site')])).toEqual(
      expect.arrayContaining(['multiple_roots', 'root_has_parent']),
    );
    expect(codes([{ ...n('a', 'zz', 'site') }])).toContain('root_has_parent');
  });

  it('duplicate ids and missing parents', () => {
    expect(codes([...valid, n('prod', 's1', 'area')])).toContain('duplicate_id');
    expect(codes([...valid, n('z', 'nope', 'area')])).toContain('parent_missing');
  });

  it.each([
    ['area under feeder', n('a2', 'f1', 'area')],
    ['feeder under meter', n('f9', 'm2', 'feeder')],
    ['meter under meter', n('m9', 'm2', 'meter', { deviceId: 'x1' })],
  ])('nesting rule: %s is rejected', (_label, node) => {
    expect(codes([...valid, node])).toContain('bad_nesting');
  });

  it.each([
    ['feeder under site', n('fx', 's1', 'feeder')],
    ['area under area', n('ax', 'prod', 'area')],
    ['feeder under feeder', n('fy', 'f1', 'feeder')],
    ['meter under feeder', n('mx', 'f1', 'meter', { deviceId: null as never })],
  ])('nesting rule: %s is allowed', (_label, node) => {
    expect(codes([...valid, node])).not.toContain('bad_nesting');
  });

  it('at most one is_total per parent', () => {
    const extra = n('inc2', 's1', 'meter', { deviceId: 'x1', isTotal: true });
    expect(codes([...valid, extra])).toContain('multiple_totals');
    // different parents may each have a total
    const ok = n('t2', 'f1', 'meter', { deviceId: null as never, isTotal: true });
    expect(codes([...valid, ok])).not.toContain('multiple_totals');
  });

  it('a transformer incomer counts against its own transformer, so each transformer may have one', () => {
    const two = [
      n('sup', 's1', 'supply'),
      n('tx1', 'sup', 'transformer'),
      n('i1', 'tx1', 'meter', { deviceId: 'x1', isTotal: true }),
      n('tx2', 'sup', 'transformer'),
      n('i2', 'tx2', 'meter', { deviceId: 'x2', isTotal: true }),
    ];
    expect(codes([...valid, ...two])).not.toContain('multiple_totals');
    const dup = n('i3', 'tx2', 'meter', { deviceId: 'x3', isTotal: true });
    expect(codes([...valid, ...two, dup])).toContain('multiple_totals');
  });

  it('is_total only on a meter', () => {
    expect(codes([...valid, n('a9', 's1', 'area', { isTotal: true })])).toContain(
      'total_not_meter',
    );
  });

  it('meter <-> device mapping', () => {
    expect(codes([...valid, n('mm', 's1', 'meter')])).toContain('meter_needs_device');
    expect(codes([...valid, n('ff', 's1', 'feeder', { deviceId: 'd3' })])).toContain(
      'device_on_non_meter',
    );
    expect(codes([...valid, n('dup', 'prod', 'meter', { deviceId: 'd2' })])).toContain(
      'duplicate_device',
    );
    expect(codes([...valid, n('u', 'prod', 'meter', { deviceId: 'ghost' })])).toContain(
      'unknown_device',
    );
    expect(codes([...valid, n('u', 'prod', 'meter', { deviceId: 'ghost' })], false)).not.toContain(
      'unknown_device',
    );
  });

  it('a device of another site is rejected when device knowledge is given', () => {
    const other = new Map([['x1', { siteId: 'other' }]]);
    const issues = validateHierarchy(
      { siteId: 's1', nodes: [n('s1', null, 'site'), n('m', 's1', 'meter', { deviceId: 'x1' })] },
      { devices: other },
    );
    expect(issues.map((i) => i.code)).toEqual(['device_other_site']);
  });

  it('detects cycles', () => {
    const cyc = [
      n('s1', null, 'site'),
      n('a', 'b', 'area'),
      n('b', 'a', 'area'),
      n('c', 'a', 'area'),
    ];
    const found = validateHierarchy({ siteId: 's1', nodes: cyc }).filter((i) => i.code === 'cycle');
    expect(found).toHaveLength(1); // one issue per cycle, not per member
    expect(codes([n('s1', null, 'site'), n('a', 'a', 'area')])).toContain('cycle');
  });

  it('rejects over-long paths', () => {
    const nodes: HierarchyNodeInput[] = [n('s1', null, 'site')];
    let parent = 's1';
    for (let i = 0; i < 20; i++) {
      const id = `a${i}`.padEnd(60, 'x');
      nodes.push(n(id, parent, 'area'));
      parent = id;
    }
    expect(codes(nodes)).toContain('path_too_long');
  });
});

describe('HierarchyDocSchema', () => {
  it('strips path/depth from a previous GET and applies defaults', () => {
    const doc = HierarchyDocSchema.parse({
      siteId: 's1',
      nodes: [{ id: 's1', parentId: null, kind: 'site', name: ' Plant ', path: '/s1/', depth: 0 }],
    });
    expect(doc.nodes[0]).toEqual({
      id: 's1',
      parentId: null,
      kind: 'site',
      name: 'Plant',
      deviceId: null,
      isTotal: false,
    });
  });

  it('rejects bad ids, kinds and blank names', () => {
    const bad = (node: object) =>
      HierarchyDocSchema.safeParse({ siteId: 's1', nodes: [node] }).success;
    expect(bad({ id: 'a/b', parentId: null, kind: 'site', name: 'x' })).toBe(false);
    expect(bad({ id: 'a', parentId: null, kind: 'hvac', name: 'x' })).toBe(false);
    expect(bad({ id: 'a', parentId: null, kind: 'site', name: '   ' })).toBe(false);
  });
});

describe('layoutHierarchy', () => {
  it('rebuilds path and depth depth-first with siblings by sortOrder', () => {
    const out = layoutHierarchy([
      n('m3', 'prod', 'meter', { deviceId: 'd3', sortOrder: 5 }),
      n('s1', null, 'site'),
      n('f1', 'prod', 'feeder', { sortOrder: 1 }),
      n('prod', 's1', 'area'),
      n('m2', 'f1', 'meter', { deviceId: 'd2' }),
    ]);
    expect(out.map((x) => [x.id, x.path, x.depth, x.sortOrder])).toEqual([
      ['s1', '/s1/', 0, 0],
      ['prod', '/s1/prod/', 1, 0],
      ['f1', '/s1/prod/f1/', 2, 0],
      ['m2', '/s1/prod/f1/m2/', 3, 0],
      ['m3', '/s1/prod/m3/', 2, 1],
    ]);
  });
});

describe('parseIfMatch', () => {
  it('accepts plain, quoted and weak forms', () => {
    expect(parseIfMatch('3')).toBe(3);
    expect(parseIfMatch('"7"')).toBe(7);
    expect(parseIfMatch('W/"0"')).toBe(0);
    expect(parseIfMatch('abc')).toBeNull();
    expect(parseIfMatch(undefined)).toBeNull();
  });
});

describe('demo hierarchy file', () => {
  it('tools/demo/hierarchy.emssim.json is valid: site -> Utility -> Transformer -> incomer and areas', () => {
    const raw = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../tools/demo/hierarchy.emssim.json'), 'utf8'),
    );
    const doc = HierarchyDocSchema.parse({ ...raw, siteId: 's1' });
    const devices = new Map(
      doc.nodes.filter((x) => x.deviceId).map((x) => [x.deviceId as string, { siteId: 's1' }]),
    );
    expect(validateHierarchy(doc, { devices })).toEqual([]);
    const byId = new Map(doc.nodes.map((x) => [x.id, x]));
    expect(byId.get('utility')).toMatchObject({ kind: 'supply', parentId: 'site', ratingKv: 11 });
    expect(byId.get('xfmr')).toMatchObject({ kind: 'transformer', parentId: 'utility' });
    expect(byId.get('incomer')).toMatchObject({ parentId: 'xfmr', isTotal: true });
  });
});
