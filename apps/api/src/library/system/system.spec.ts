import { DashboardDocSchema, GADGET_META, type DashboardDoc } from '@qtech-ems/contracts';
import { SYSTEM_ITEMS, findSystemItem } from './index';

const EXPECTED = [
  [
    'sys-plant-energy-summary',
    '1 - Plant Energy',
    'Plant Summary',
    [
      'Green KPIs',
      'Energy Usage (kWh)',
      'Energy Cost Breakdown',
      'Weather',
      'Recent Voltage Events',
    ],
  ],
  [
    'sys-plant-energy-annual',
    '1 - Plant Energy',
    'Energy - Annual',
    ['Total Active Energy (kWh)', 'Total Reactive Energy (kvarh)', 'Monthly Peak Demand (kW)'],
  ],
  [
    'sys-plant-energy-last30',
    '1 - Plant Energy',
    'Energy - Last 30 Days',
    ['Total Active Energy (kWh)', 'Daily Peak Demand (kW)', 'Daily Energy with Power Factor'],
  ],
  [
    'sys-plant-energy-cost',
    '1 - Plant Energy',
    'Energy - Cost Comparison',
    ['Total Energy Cost', 'Total Energy Cost', 'Total Energy Cost', 'Energy Cost by Area'],
  ],
  [
    'sys-plant-energy-ranking',
    '1 - Plant Energy',
    'Plant - Consumption Ranking',
    ['Area Energy Ranking', 'Meter Energy Ranking by Day'],
  ],
  [
    'sys-plant-energy-heatmaps',
    '1 - Plant Energy',
    'Plant - Heat Maps',
    ['Site Energy by Hour and Day', 'Peak Demand by Hour and Day', 'Energy by Area (hour x day)'],
  ],
  ['sys-plant-energy-sankey', '1 - Plant Energy', 'Plant - Sankey Diagram', ['Plant Energy Flow']],
  ['sys-plant-energy-status', '1 - Plant Energy', 'Plant - Status Table', ['Meter Status']],
  [
    'sys-operations-live',
    '2 - Operations',
    'Live Load & Demand',
    ['Site Now', '24 h Load Profile'],
  ],
  [
    'sys-operations-pq',
    '2 - Operations',
    'Power Quality Overview',
    ['Voltage Unbalance', 'Current Unbalance', 'Power Factor', 'Frequency', 'THD'],
  ],
  [
    'sys-operations-balance',
    '2 - Operations',
    'Energy Balance & Losses',
    ['Incomer vs Sum of Children', 'Balance by Area'],
  ],
  [
    'sys-operations-health',
    '2 - Operations',
    'Data Health & Events',
    ['Data Health by Meter', 'Communication Events'],
  ],
] as const;

describe('system dashboards', () => {
  it('lists the 12 mockup dashboards in order with stable ids and folders', () => {
    expect(SYSTEM_ITEMS.map((i) => [i.id, i.folder, i.name])).toEqual(
      EXPECTED.map((e) => [e[0], e[1], e[2]]),
    );
    for (const i of SYSTEM_ITEMS) {
      expect(i.kind).toBe('dashboard');
      expect(i.scope).toBe('system');
      expect(i.revision).toBe(0);
    }
  });

  it('gadget titles equal the mockup, in order', () => {
    for (const [id, , , titles] of EXPECTED) {
      if (!titles) continue;
      const doc = findSystemItem(id)!.doc as DashboardDoc;
      expect(doc.gadgets.map((g) => g.title)).toEqual(titles);
    }
  });

  it('every document parses, uses known gadget types and a period from its own list', () => {
    for (const item of SYSTEM_ITEMS) {
      const doc = DashboardDocSchema.parse(item.doc);
      expect(doc.id).toBe(item.id);
      expect(doc.layout).toBeDefined();
      for (const g of doc.gadgets) {
        expect(GADGET_META[g.type]).toBeDefined();
        if (g.periods?.length) expect(g.periods).toContain(g.period);
        // SD1: the picker never offers a period the gadget type cannot read
        const bad = (g.periods ?? []).filter((p) => !GADGET_META[g.type].periods.includes(p));
        expect({ gadget: `${item.id} ${g.title}`, bad }).toEqual({
          gadget: `${item.id} ${g.title}`,
          bad: [],
        });
        expect(g.cell).toBeDefined();
        expect(g.cell!.w).toBeLessThanOrEqual(doc.layout!.cols);
      }
    }
  });

  it('the plant summary grid is 3 x 2 with a double-width last cell', () => {
    const doc = findSystemItem('sys-plant-energy-summary')!.doc as DashboardDoc;
    expect(doc.layout).toMatchObject({ cols: 3, rows: 2 });
    expect(doc.gadgets.map((g) => g.cell?.w)).toEqual([1, 1, 1, 1, 2]);
  });

  it('findSystemItem answers unknown ids with undefined', () => {
    expect(findSystemItem('sys-nope')).toBeUndefined();
  });
});
