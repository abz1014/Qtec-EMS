import { describe, expect, it } from 'vitest';
import type { HierarchyResponse, Wiring } from '@qtech-ems/contracts';
import { addBlocked, planLines, type Tags } from './lines';
import { meterRows, plantOf, readOf, siteReads } from './plant';
import { healthDot } from './health';
import { routeView, type View } from './view';

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  deviceId: string | null = null,
  isTotal = false,
) => ({ id, parentId, kind, name: id, deviceId, isTotal, sortOrder: 0, path: `/${id}/`, depth: 0 });

const h = {
  siteId: 's',
  revision: 1,
  nodes: [
    node('site', null, 'site'),
    node('grid', 'site', 'supply'),
    node('tx', 'grid', 'transformer'),
    node('main', 'tx', 'meter', 'main', true),
    node('prod', 'tx', 'area'),
    node('a', 'prod', 'meter', 'a'),
    node('b', 'prod', 'meter', 'b'),
    node('old', 'prod', 'meter', 'old'),
  ],
  unassigned: [{ id: 'u', name: 'Spare', enabled: true }],
  retired: [{ id: 'old', name: 'Old chiller', enabled: false, nodeId: 'old' }],
} as unknown as HierarchyResponse;
const plant = plantOf(h);

const ALL = [
  'p_total',
  'pf_total',
  'v_ln_avg',
  'v_ll_avg',
  'v_an',
  'v_bn',
  'v_cn',
  'v_ab',
  'v_bc',
  'v_ca',
  'i_avg',
  'p_a',
  'p_b',
  'p_c',
  'q_total',
  's_total',
  'freq',
  'e_act_del',
];
const tags: Tags = new Map(
  ['main', 'a', 'b'].map((id) => [id, new Map(ALL.map((k) => [k, null]))]),
);
const wiring = new Map<string, Wiring>([['b', 3]]);
const plan = (patch: Partial<View>) =>
  planLines({ ...routeView('new'), ...patch }, plant, tags, wiring);

describe('the site and its meters', () => {
  it('reads the one incomer for the whole site', () => {
    expect(readOf(plant, '').ids).toEqual(['main']);
    expect(siteReads(plant)).toBe('reads main');
  });

  it('lists meters by place, without retired ones, joining supply and transformer', () => {
    const rows = meterRows(plant);
    expect(rows[0]).toMatchObject({ kind: 'heading', name: 'grid › tx' });
    expect(rows.map((r) => r.name)).not.toContain('old');
  });

  it('dots: green fresh, amber late, red offline, grey disabled or retired', () => {
    const none = { retired: false, disabled: false };
    const dot = (f: typeof none, kind: 'online' | 'stale' | 'offline') =>
      healthDot(f, undefined, { kind, label: '' }, '2026-12-02T00:00:00Z', 0)?.tone;
    expect(dot(none, 'online')).toBe('ok');
    expect(dot(none, 'stale')).toBe('stale');
    expect(dot(none, 'offline')).toBe('off');
    expect(dot({ ...none, disabled: true }, 'online')).toBe('gr');
    expect(dot({ ...none, retired: true }, 'online')).toBe('gr');
  });
});

describe('lines', () => {
  it('the default view is never empty: the site reads its incomer', () => {
    expect(plan({}).lines.map((l) => l.param)).toEqual(['node:site:p_total']);
  });

  it('3-wire: line-to-line voltage, no per-phase kW, with the reason', () => {
    expect(plan({ src: 'dev:b', q: 'voltage' }).lines[0]!.tag).toBe('v_ll_avg');
    expect(plan({ src: 'dev:b', q: 'voltage', phases: true }).lines.map((l) => l.tag)).toEqual([
      'v_ab',
      'v_bc',
      'v_ca',
    ]);
    const p = plan({ src: 'dev:b', phases: true });
    expect(p.lines.map((l) => l.tag)).toEqual(['p_total']);
    expect(p.notes.join()).toContain('3-wire');
  });

  it('keeps to 8 lines and says so', () => {
    const p = plan({
      phases: true,
      more: ['dev:a', 'dev:main', 'prod'].map((src) => ({ src, q: '' })),
    });
    expect(p.lines).toHaveLength(8);
    expect(p.notes.join()).toContain('A chart shows up to 8 lines');
    expect(addBlocked(p, 'power')).toContain('up to 8 lines');
  });

  it('keeps to 2 units and says so; kW, kVAR and kVA share a scale', () => {
    const p = plan({ reactive: true, more: [{ src: '=', q: 'pf' }] });
    expect(p.lines.map((l) => [l.tag, l.axis])).toEqual([
      ['p_total', 0],
      ['q_total', 0],
      ['s_total', 0],
      ['pf_total', 1],
    ]);
    const full = plan({
      more: [
        { src: '=', q: 'pf' },
        { src: '=', q: 'voltage' },
      ],
    });
    expect(full.lines.map((l) => l.tag)).toEqual(['p_total', 'pf_total']);
    expect(full.notes.join()).toContain('room for 2 units');
    expect(addBlocked(full, 'current')).toContain('2 units');
    expect(plan({ oneAxis: true, more: [{ src: '=', q: 'pf' }] }).lines[1]!.axis).toBe(0);
  });

  it('a retired or unknown meter is left out with a note', () => {
    const p = plan({
      more: [
        { src: 'dev:old', q: '' },
        { src: 'dev:zzz', q: '' },
      ],
    });
    expect(p.lines).toHaveLength(1);
    expect(p.notes).toHaveLength(2);
  });

  it('a link that names nothing readable shows the whole site', () => {
    const p = plan({ src: 'gone', fallback: true });
    expect(p.lines[0]!.param).toBe('node:site:p_total');
    expect(p.notes.join()).toContain('whole site');
  });

  it('energy does not share a chart with other values', () => {
    const p = plan({ q: 'energy', more: [{ src: '=', q: 'pf' }] });
    expect(p.energy).toBe(true);
    expect(p.lines).toHaveLength(1);
    expect(p.notes.join()).toContain('cannot share a chart');
  });

  it('an old energy link narrows the bars and says where a meter went', () => {
    const p = plan({ q: 'energy', src: '@each', only: ['a', 'old', 'zzz'] });
    expect(p.notes.join()).toContain('2 meters from the link are no longer available');
  });
});

describe('a site with several incoming supplies', () => {
  // two parallel feeds: two transformers, each with its own incomer
  const two = plantOf({
    ...h,
    nodes: [
      ...h.nodes,
      node('tx2', 'grid', 'transformer'),
      node('main2', 'tx2', 'meter', 'main2', true),
    ],
  } as HierarchyResponse);
  const planTwo = (patch: Partial<View>) =>
    planLines({ ...routeView('new'), ...patch }, two, tags, wiring);

  it('asks for a supply instead of one voltage or power factor', () => {
    for (const q of ['voltage', 'pf']) {
      const got = planTwo({ q });
      expect(got.lines).toEqual([]);
      expect(got.choose).toEqual({ from: null, ids: ['main', 'main2'] });
    }
  });

  it('still adds up power, and asks for the compared line only', () => {
    const got = planTwo({ more: [{ src: '=', q: 'pf' }] });
    expect(got.lines.map((l) => l.tag)).toEqual(['p_total']);
    expect(got.choose).toEqual({ from: 0, ids: ['main', 'main2'] });
  });

  it('a site with one supply is not asked', () => {
    expect(plan({ q: 'pf' }).choose).toBeUndefined();
  });
});
