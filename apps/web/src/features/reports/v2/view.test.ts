import { describe, expect, it } from 'vitest';
import {
  type EnergyUsageReportDoc,
  type HierarchyResponse,
  type NodeEnergy,
} from '@qtech-ems/contracts';
import { toSiteIso } from '@/features/energy/model';
import { buildEnergyUsageReport } from '@/features/reports/energy-usage/model';
import { energyHandler } from '@/shared/api/mock/fixtures/mockup/handlers/energy';
import { hierarchyHandler } from '@/shared/api/mock/fixtures/mockup/handlers/hierarchy';
import { MOCKUP_NOW } from '@/shared/api/mock/fixtures/mockup/demo-data';
import { ask } from '@/shared/api/mock/fixtures/mockup/handlers/testUtil';
import { indexHierarchy, pruneNested, resolveSources, selectionOverlaps } from '@/shared/hierarchy';
import { reportRange } from './periods';
import { costQuery } from './useEnergyReport';
import { cellText, csvRows, energyView, sharePct, shareText } from './view';

// The frozen mockup clock; every figure below is the energy service's (fixture) answer for the same query.
const NOW = MOCKUP_NOW - 5 * 3_600_000;
const range = reportRange('last_30d', NOW)!;

async function build(selection: string[], factor: number | null = 0.4) {
  const h = (await ask(hierarchyHandler, '/hierarchy'))!.body as HierarchyResponse;
  const idx = indexHierarchy(h);
  const q = `?from=${encodeURIComponent(toSiteIso(range.from))}&to=${encodeURIComponent(toSiteIso(range.to))}&grain=day&tagKey=e_act_del`;
  const energy = (await ask(energyHandler, '/energy/nodes', q))!.body as NodeEnergy;
  const sel = selection.length ? pruneNested(selection, idx) : [idx.root!.id];
  const sources = resolveSources(sel, idx, { unassigned: h.unassigned });
  const doc = buildEnergyUsageReport({
    data: energy,
    sources,
    siteId: h.siteId,
    siteName: 'Demo Plant',
    generatedBy: 'Tester',
    now: NOW,
    preset: '30d',
    range,
    rollup: 'day',
    average: { unit: 'day', dataUnits: 30, periodUnits: 30, estimatedMinutes: 0 },
    includeQuality: true,
    emissionFactorKgPerKwh: factor,
  });
  const node = (id: string) => energy.nodes.find((n) => n.nodeId === id)!;
  return { doc, sources, node, energy, view: energyView(doc, { state: 'unset' }, factor) };
}

const num = (s: string) => Number(s.replace(/,/g, ''));

describe('Energy Usage report totals equal GET /energy/nodes', () => {
  it('empty selection is the site total meter', async () => {
    const { doc, node, view, sources } = await build([]);
    expect(sources[0]!.mode).toBe('total');
    const total = node('site1').total as number;
    expect(total).toBeGreaterThan(0);
    expect(doc.sources[0]!.total).toBe(Math.round(total * 1000) / 1000);
    expect(num(view.kpis[0]!.v)).toBe(Math.round(total));
    expect(view.totalRow).toEqual(['Total', Math.round(total), 100]);
    // the per-period rows add up to the service's total (to the rounding of each row)
    const rows = view.rows.reduce((a, r) => a + (r[1] as number), 0);
    expect(Math.abs(rows - total)).toBeLessThanOrEqual(view.rows.length / 2 + 1);
    // carbon is energy x factor, in tonnes
    expect(num(view.kpis[4]!.v)).toBeCloseTo((total * 0.4) / 1000, 1);
  });

  it("several sources add the nodes' totals once each", async () => {
    const { doc, node, view } = await build(['area-a', 'area-b', 'utilities']);
    const sum = ['area-a', 'area-b', 'utilities'].reduce(
      (a, id) => a + (node(id).total as number),
      0,
    );
    expect(doc.sources.map((s) => s.id)).toEqual(['area-a', 'area-b', 'utilities']);
    expect(num(view.kpis[0]!.v)).toBe(Math.round(sum));
    expect(view.sub!.rows.map((r) => r[0])).toEqual(doc.sources.map((s) => s.label));
    expect(view.sub!.rows.reduce((a, r) => a + (r[1] as number), 0)).toBeCloseTo(sum, -1);
  });

  it('an ancestor wins: an area and one of its meters is just the area', async () => {
    const { doc, node, view } = await build(['m02', 'area-a']);
    expect(doc.sources.map((s) => s.id)).toEqual(['area-a']);
    expect(num(view.kpis[0]!.v)).toBe(Math.round(node('area-a').total as number));
    expect(view.sub).toBeUndefined();
    // the whole site and any area is just the site
    const site = await build(['site1', 'area-b']);
    expect(site.doc.sources.map((s) => s.id)).toEqual(['site1']);
    expect(num(site.view.kpis[0]!.v)).toBe(Math.round(site.node('site1').total as number));
  });

  it('retired meters are never counted in an area', async () => {
    const { sources, node, view } = await build(['utilities']);
    expect(sources[0]!.deviceIds).not.toContain('m12');
    expect(sources[0]!.retiredDeviceIds).toEqual([]);
    expect(num(view.kpis[0]!.v)).toBe(Math.round(node('utilities').total as number));
  });

  it('a cost built on partial data says so on the tile and in the notes (answer 200)', async () => {
    const { doc } = await build([], null);
    const sentence = 'The total is partial: data from 1 of 2 meters (B: comm lost).';
    const v = energyView(doc, { state: 'value', total: 100, note: '', partial: sentence }, null);
    expect(v.kpis[3]).toMatchObject({ l: 'Energy cost', n: 'partial' });
    expect(v.notes).toContain(sentence);
    expect(energyView(doc, { state: 'value', total: 100, note: '' }, null).notes).not.toContain(
      sentence,
    );
  });

  it('a missing incomer: the sentence on a dashed tile, "partial" on a cost up to the date', async () => {
    const { doc } = await build([], null);
    const sentence = 'one: incomer missing, so no cost or maximum demand is given.';
    const none = energyView(doc, { state: 'noIncomer', note: sentence }, null);
    expect(none.kpis[3]).toMatchObject({ l: 'Energy cost', v: '—', n: sentence });
    expect(none.notes).toContain(sentence);
    const part = energyView(doc, { state: 'value', total: 100, note: '', money: [sentence] }, null);
    expect(part.kpis[3]).toMatchObject({ n: 'partial' });
    expect(part.notes.filter((n) => n === sentence)).toHaveLength(1);
  });

  it('shows a dash, never zero, when a figure is missing', async () => {
    const { doc } = await build([], null);
    const v = energyView(doc, { state: 'unset' }, null);
    expect(v.kpis[3]).toMatchObject({ l: 'Energy cost', v: '—', n: 'Set tariff in Setup' });
    expect(v.kpis[4]).toMatchObject({ l: 'Carbon', v: '—' });
    const withCost = energyView(
      doc,
      { state: 'value', total: 1234567, note: 'example tariff' },
      0.4,
    );
    expect(withCost.kpis[3]).toMatchObject({ v: '1,234,567', u: 'PKR', n: 'example tariff' });
  });

  it('uses the mockup table number format and CSV rows end with the total', async () => {
    expect(cellText(3.9)).toBe('3.900');
    expect(cellText(15549)).toBe('15,549');
    expect(cellText(12.34)).toBe('12.3');
    expect(cellText(null)).toBe('-');
    const { view } = await build([]);
    expect(csvRows(view).at(-1)).toEqual(view.totalRow);
    expect(view.headers).toEqual(['Period', 'Energy (kWh)', 'Share of total (%)']);
    expect(view.rows[0]![0]).toBe('04 Nov');
  });

  it('a period with no data is a dash, never 0 (X3Q-P1-05)', async () => {
    const { doc } = await build([]);
    const gap = structuredClone(doc);
    gap.buckets[2]!.values = gap.buckets[2]!.values.map(() => null);
    const view = energyView(gap, { state: 'unset' }, 0.4);
    expect(view.rows[2]![1]).toBeNull();
    expect(view.rows[2]![2]).toBeNull();
    expect(cellText(view.rows[2]![1]!)).toBe('-');
    expect(typeof view.rows[1]![1]).toBe('number');
    // no data at all: the total row is a dash too
    const none = structuredClone(doc);
    none.sources.forEach((s) => (s.total = null));
    expect(energyView(none, { state: 'unset' }, 0.4).totalRow).toEqual(['Total', null, null]);
  });

  it('share column: one format, dash for no data or no usable total, never 100.0 for a part (X3Q-P4-04)', async () => {
    const text = (part: number | null, total: number | null) => shareText(sharePct(part, total));
    expect(text(2530, 4002)).toBe('63.2');
    expect(text(4002, 4002)).toBe('100.0');
    expect(text(8, 4002)).toBe('0.2');
    expect(text(0.5, 4002)).toBe('<0.1');
    expect(text(0, 4002)).toBe('0.0');
    // a negative part (net export bucket) keeps its sign; it is not a tiny positive share
    expect(text(-16, 4002)).toBe('-0.4');
    // #227: a tiny negative share prints 0.0, never -0.0
    expect(text(-0.4, 4002)).toBe('0.0');
    expect(text(-0.0001, 4002)).toBe('0.0');
    expect(shareText(-0)).toBe('0.0');
    expect(text(null, 4002)).toBe('-');
    // a part that is not the whole never reads 100.0
    expect(text(99.97, 100)).toBe('>99.9');
    expect(text(100, 100)).toBe('100.0');
    // zero, negative or missing total: dashes
    expect(text(0, 0)).toBe('-');
    expect(text(5, 0)).toBe('-');
    expect(text(5, -10)).toBe('-');
    expect(text(5, null)).toBe('-');
    const { view, doc } = await build([]);
    expect(view.shareCol).toBe(2);
    for (const r of view.rows) expect(typeof r[2]).toBe('number');
    expect(view.totalRow![2]).toBe(100);
    expect(shareText(view.totalRow![2] as number)).toBe('100.0');
    // zero total: every share and the total's share are null (dash)
    const zero = structuredClone(doc);
    zero.buckets.forEach((b) => (b.values = b.values.map(() => 0)));
    zero.sources.forEach((s) => (s.total = 0));
    const zv = energyView(zero, { state: 'unset' }, 0.4);
    for (const r of zv.rows) expect(r[2]).toBeNull();
    expect(zv.totalRow![2]).toBeNull();
    // CSV keeps numbers (and null for a dash)
    expect(csvRows(view).every((r) => typeof r[2] === 'number' || r[2] === null)).toBe(true);
  });

  it('cost query: empty selection asks for the site total, unassigned-only has no cost', () => {
    expect(costQuery([], ['site1'], 1, 2)).toEqual({ nodeIds: [], from: 1, to: 2 });
    expect(costQuery(['unassigned:x'], ['unassigned:x'], 1, 2)).toBe('na');
    expect(costQuery(['a', 'unassigned:x'], ['a', 'unassigned:x'], 1, 2)).toEqual({
      nodeIds: ['a'],
      from: 1,
      to: 2,
    });
  });

  it('two incomers are costed by their nodes, not flagged as unassigned', () => {
    expect(costQuery(['i1', 'i2'], ['i1', 'i2'], 1, 2)).toEqual({
      nodeIds: ['i1', 'i2'],
      from: 1,
      to: 2,
    });
    expect(
      costQuery(['unassigned:x', 'unassigned:y'], ['unassigned:x', 'unassigned:y'], 1, 2),
    ).toBe('na');
  });

  it('a ticked selection that overlaps keeps its (pruned) grand total and says so in a note', async () => {
    const h = (await ask(hierarchyHandler, '/hierarchy'))!.body as HierarchyResponse;
    const ticked = ['area-a', 'm02'];
    expect(selectionOverlaps(ticked, h)).toBe(true);
    const { doc, node } = await build(ticked);
    const plain = energyView(doc, { state: 'unset' }, null, false);
    const v = energyView(doc, { state: 'unset' }, null, selectionOverlaps(ticked, h));
    // counted once: the group's own figure, with m02 not added on top
    expect(doc.sources.map((x) => x.id)).toEqual(['area-a']);
    expect(v.kpis[0]!.v).toBe(plain.kpis[0]!.v);
    expect(v.kpis[0]!.v).not.toBe('—');
    expect(node('area-a')).toBeDefined();
    expect(v.notes).toContain(
      'Some selected meters are already included in a parent total and were counted once.',
    );
    expect(plain.notes).not.toContain(
      'Some selected meters are already included in a parent total and were counted once.',
    );
  });
});

describe('modelView (server report model, B5.6a)', () => {
  it('keeps a missing reading as null (a dash), never 0, and carries the sub-tables and notes', async () => {
    const { modelView } = await import('./view');
    const v = modelView({
      title: 'Power Factor',
      subtitle: '',
      generatedAt: '2026-12-03T10:00:00+05:00',
      generatedBy: 'x',
      meta: { siteName: 'P', sourcesText: 'Site total', periodText: 'p', rollupText: 'Daily' },
      kpis: [
        { label: 'Average', value: '0.93', unit: '', note: null },
        { label: 'Lowest', value: '0.81', unit: '', note: '02 Dec' },
      ],
      chart: {
        kind: 'line',
        categories: ['01 Dec', '02 Dec'],
        series: [{ name: 'PF', data: [0.9, null] }],
        yName: 'PF',
      },
      table: {
        headers: ['Period', 'PF'],
        rows: [
          ['01 Dec', 0.9],
          ['02 Dec', null],
        ],
        totalRow: ['Total', null],
      },
      subTables: [
        { title: 'A', headers: ['x'], rows: [['1']] },
        { title: 'B', headers: ['y'], rows: [['2']] },
      ],
      notes: ['one note'],
    });
    expect(v.kpis).toEqual([
      { l: 'Average', v: '0.93', u: '' },
      { l: 'Lowest', v: '0.81', u: '', n: '02 Dec' },
    ]);
    expect(v.rows[1]).toEqual(['02 Dec', null]);
    expect(cellText(v.rows[1]![1]!)).toBe('-');
    expect(v.sub?.title).toBe('A');
    expect(v.moreSubs?.map((s) => s.title)).toEqual(['B']);
    expect(v.notes).toEqual(['one note']);
    expect(v.shareCol).toBeUndefined();
  });
});

describe('Energy Usage average (B-1, owner answers 2 and 2a to 2c)', () => {
  const doc = (
    total: number | null,
    average: EnergyUsageReportDoc['average'],
    over: Partial<EnergyUsageReportDoc> = {},
  ): EnergyUsageReportDoc => ({
    schemaVersion: 1,
    template: 'energy_usage',
    siteId: 's',
    siteName: 'Site',
    tz: 'Asia/Karachi',
    generatedAt: '2026-12-05T00:00:00+05:00',
    generatedBy: 'Tester',
    period: {
      preset: 'custom',
      label: 'Custom',
      from: '2026-11-01T00:00:00+05:00',
      to: '2026-12-01T00:00:00+05:00',
    },
    rollup: 'day',
    tagKey: 'e_act_del',
    unit: 'kWh',
    includeQuality: false,
    sources: [
      {
        id: 'm1',
        label: 'Meter',
        mode: 'device',
        meterCount: 1,
        total,
        complete: true,
        partialBuckets: 0,
        gapBuckets: 0,
        resetBuckets: 0,
        missingBuckets: 0,
      },
    ],
    buckets: [
      { ts: '2026-11-05T00:00:00+05:00', values: [total], flags: 0 },
      { ts: '2026-11-06T00:00:00+05:00', values: [null], flags: 0 },
    ],
    ...(average ? { average } : {}),
    notes: [],
    ...over,
  });
  const avg = (d: EnergyUsageReportDoc) =>
    energyView(d, { state: 'unset' }, null).kpis.find((k) => k.l.startsWith('Average per'))!;

  it('4,941 kWh with data on 3 of 30 production days is 1,647 per day (was 247), with the days it is based on', () => {
    const k = avg(doc(4941, { unit: 'day', dataUnits: 3, periodUnits: 30, estimatedMinutes: 0 }));
    expect(k).toEqual({
      l: 'Average per production day',
      v: '1,647',
      u: 'kWh',
      n: 'data for 3 of 30 production days',
    });
  });

  it('names the estimated time', () => {
    const k = avg(
      doc(360, { unit: 'day', dataUnits: 1.5, periodUnits: 30, estimatedMinutes: 190 }),
    );
    expect(k.v).toBe('240');
    expect(k.n).toBe(
      'data for 1.5 of 30 production days. Includes 3 h 10 min of estimated energy (from meter counter)',
    );
  });

  it('no data: a dash and the plain reason, never 0', () => {
    const k = avg(doc(null, { unit: 'day', dataUnits: 0, periodUnits: 30, estimatedMinutes: 0 }));
    expect(k.v).toBe('\u2014');
    expect(k.n).toBe('no data in this period');
  });

  it('an hour report is per hour and a month report per month (answer 2a)', () => {
    expect(
      avg(
        doc(
          24,
          { unit: 'hour', dataUnits: 4, periodUnits: 24, estimatedMinutes: 0 },
          { rollup: 'hour' },
        ),
      ),
    ).toEqual({ l: 'Average per hour', v: '6', u: 'kWh', n: 'data for 4 of 24 hours' });
    expect(
      avg(
        doc(
          300,
          { unit: 'month', dataUnits: 1.5, periodUnits: 3, estimatedMinutes: 0 },
          { rollup: 'month' },
        ),
      ),
    ).toEqual({ l: 'Average per month', v: '200', u: 'kWh', n: 'data for 1.5 of 3 months' });
  });

  it('a document saved before the rule keeps its old figure and shows a dash for the note (answer 2c)', () => {
    // no `average`: the old figure is the total over the buckets shown (the empty last one is not counted): 4,941 / 1
    const k = avg(doc(4941, undefined));
    expect(k).toEqual({ l: 'Average per day', v: '4,941', u: 'kWh', n: '\u2014' });
  });
});
