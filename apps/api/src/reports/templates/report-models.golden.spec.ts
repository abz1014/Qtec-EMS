/**
 * Golden models of the six templates (B5.4u). The built model JSON of every case below was captured on main
 * before the helpers were unified; the refactor must reproduce it byte for byte. A case that throws is stored as
 * `{ error }`. To refresh the file on purpose: `UPDATE_GOLDEN=1 npx jest report-models.golden`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  EnergyBucket,
  HierarchyResponse,
  NodeEnergyDevice,
  ReportParams,
} from '@qtech-ems/contracts';
import type { AlarmRow, HierarchySnapshot, ReportDataPorts } from './report-scope';
import { alarmSummaryTemplate } from './alarm-summary';
import { co2Template } from './co2';
import { dataHealthTemplate } from './data-health';
import { demandMdiTemplate } from './demand-mdi';
import { energyUsageTemplate } from './energy-usage';
import { powerFactorTemplate } from './power-factor';
import {
  NOW as SCOPE_NOW,
  params as scopeParams,
  siteWithRetiredOnlyArea as scopeRetiredOnlyArea,
  snapshot,
  unusedPorts,
} from './scope.fixtures';
import {
  ACTIVE_WH,
  NOW as TMPL_NOW,
  demandSamples,
  fakePorts,
  params as tmplParams,
  siteHierarchy,
  siteWithRetiredOnlyArea,
  siteWithUnplacedRetired,
} from './template.fixtures';
import type { ReportRequester } from '../report.model';

const GOLDEN = resolve(__dirname, 'report-models.golden.json');
const WHO: ReportRequester = { id: 'u1', name: 'Ayesha' };
type Src = ReportParams['sources'];
const dev = (id: string) => ({ kind: 'device' as const, id });
const node = (id: string) => ({ kind: 'node' as const, id });

// ---------------------------------------------------------------------------------------------- case data

interface Case {
  id: string;
  run: () => Promise<unknown>;
}
const cases: Case[] = [];
const add = (id: string, run: () => Promise<unknown>) => cases.push({ id, run });

/** Energy Usage, Demand / MDI and Power Factor over the template site (Dec 1-3, day 3 running). */
const TMPL_SOURCES: [string, Src][] = [
  ['empty', []],
  ['node-prod', [node('prod')]],
  ['ancestor-and-descendant', [node('prod'), dev('D1')]],
  ['two-meters', [dev('D1'), dev('D3')]],
  ['sole-retired', [dev('D4')]],
  ['retired-in-mix', [dev('D3'), dev('D4')]],
  ['unassigned-alone', [dev('D5')]],
  ['unassigned-in-mix', [dev('D5'), dev('D1')]],
  ['retired-meter-twice', [node('m4'), dev('D4')]],
  ['unknown-node', [node('nope')]],
  ['unknown-device', [dev('nope')]],
];
const samples = {
  D_TOT: demandSamples([
    { dayIndex: 0, minute: 600, kw: 700 },
    { dayIndex: 1, minute: 700, kw: 760 },
    { dayIndex: 2, minute: 300, kw: 650 },
  ]),
  D1: demandSamples([
    { dayIndex: 0, minute: 100, kw: 300 },
    { dayIndex: 1, minute: 900, kw: 320 },
  ]),
  D2: demandSamples([{ dayIndex: 0, minute: 50, kw: 200 }]),
  D3: demandSamples([{ dayIndex: 2, minute: 1000, kw: 150 }]),
  D4: demandSamples([{ dayIndex: 1, minute: 20, kw: 90 }]),
  D5: demandSamples([{ dayIndex: 0, minute: 20, kw: 40 }]),
  D6: demandSamples([{ dayIndex: 0, minute: 20, kw: 30 }]),
};
const tmplPorts = (h: HierarchyResponse) =>
  fakePorts({
    hierarchy: h,
    active: { ...ACTIVE_WH, D7: [70_000, 80_000, 90_000] },
    samples: { ...samples, D7: demandSamples([{ dayIndex: 0, minute: 5, kw: 55 }]) },
    settings: { contractMdiKw: 800, emissionFactorKgPerKwh: 0.4573 },
    cost: { configured: true, total: 123456 },
  });

const TMPL_BUILDERS = {
  energy_usage: energyUsageTemplate(),
  demand_mdi: demandMdiTemplate(),
  power_factor: powerFactorTemplate(),
};
for (const [tid, template] of Object.entries(TMPL_BUILDERS)) {
  const t = tid as keyof typeof TMPL_BUILDERS;
  for (const [name, sources] of TMPL_SOURCES)
    add(`${t}/${name}`, () =>
      template.build(
        tmplPorts(siteHierarchy()),
        tmplParams({ template: t, sources }),
        new AbortController().signal,
        WHO,
      ),
    );
  for (const [name, sources] of [
    ['unplaced-retired-alone', [dev('D6')]],
    ['unplaced-retired-in-mix', [dev('D6'), dev('D1')]],
    ['site-with-unplaced-retired-empty', []],
  ] as [string, Src][])
    add(`${t}/${name}`, () =>
      template.build(
        tmplPorts(siteWithUnplacedRetired()),
        tmplParams({ template: t, sources }),
        new AbortController().signal,
        WHO,
      ),
    );
  for (const [name, sources] of [
    ['retired-only-area', [node('annex')]],
    ['retired-only-area-in-mix', [node('annex'), dev('D1')]],
  ] as [string, Src][])
    add(`${t}/${name}`, () =>
      template.build(
        tmplPorts(siteWithRetiredOnlyArea()),
        tmplParams({ template: t, sources }),
        new AbortController().signal,
        WHO,
      ),
    );
  add(`${t}/this-month-preset`, () =>
    template.build(
      tmplPorts(siteHierarchy()),
      tmplParams({ template: t, period: 'this_month', from: undefined, to: undefined }),
      new AbortController().signal,
      WHO,
    ),
  );
  add(`${t}/hourly-one-day`, () =>
    template.build(
      tmplPorts(siteHierarchy()),
      tmplParams({
        template: t,
        rollup: 'hour',
        from: '2026-12-02T00:00:00+05:00',
        to: '2026-12-03T00:00:00+05:00',
      }),
      new AbortController().signal,
      WHO,
    ),
  );
  add(`${t}/custom-bad-range`, () =>
    template.build(
      tmplPorts(siteHierarchy()),
      tmplParams({
        template: t,
        from: '2026-12-03T00:00:00+05:00',
        to: '2026-12-01T00:00:00+05:00',
      }),
      new AbortController().signal,
      WHO,
    ),
  );
}

/** Data Health, Alarm Summary and CO2 over the scope site (d1..d6, Dec 1-3, now = Dec 9). */
const SCOPE_SOURCES: [string, Src][] = [
  ['empty', []],
  ['node-a1', [node('a1')]],
  ['ancestor-and-descendant', [node('a1'), dev('d2')]],
  ['two-meters', [dev('d2'), dev('d4')]],
  ['sole-retired-device', [dev('d5')]],
  ['sole-retired-node', [node('m5')]],
  ['retired-in-mix', [dev('d4'), dev('d5')]],
  ['unplaced', [dev('d6')]],
  ['unplaced-in-mix', [dev('d6'), dev('d1')]],
  ['retired-meter-twice', [node('m5'), dev('d5')]],
  ['unknown-node', [node('nope')]],
  ['unknown-device', [dev('nope')]],
];

const bucket = (day: string, kwh: number | null, complete = true): EnergyBucket => ({
  ts: new Date(Date.parse(`${day}T00:00:00+05:00`)).toISOString(),
  energy: kwh === null ? null : String(kwh),
  nOk: 1,
  nGap: 0,
  nReset: 0,
  minutes: 1440,
  expectedMinutes: 1440,
  complete,
});
const device = (deviceId: string, series: EnergyBucket[], unit = 'kWh'): NodeEnergyDevice => ({
  deviceId,
  tagKey: 'e_act_del',
  unit,
  series,
  total: null,
  complete: true,
});
const energyByDevice: Record<string, NodeEnergyDevice> = {
  d1: device('d1', [
    bucket('2026-12-01', 1234.567),
    bucket('2026-12-02', 2000.5),
    bucket('2026-12-03', 300),
  ]),
  d2: device('d2', [
    bucket('2026-12-01', 100),
    bucket('2026-12-02', null),
    bucket('2026-12-03', 50),
  ]),
  d3: device('d3', [bucket('2026-12-01', 10), bucket('2026-12-02', 20), bucket('2026-12-03', 30)]),
  d4: device('d4', [bucket('2026-12-01', 7), bucket('2026-12-02', 8), bucket('2026-12-03', 9)]),
  d5: device('d5', [bucket('2026-12-01', 40)]),
  d8: device('d8', [bucket('2026-12-01', 60), bucket('2026-12-02', 61)]),
  d6: device('d6', [bucket('2026-12-01', 5000, false)], 'Wh'),
};
const AVAILABILITY = [
  { id: 'd1', pct: 99.5, lastGood: '2026-12-09T04:59:00Z' },
  { id: 'd2', pct: 80, lastGood: '2026-12-09T04:00:00Z' },
  { id: 'd3', pct: 95, lastGood: null },
  { id: 'd4', pct: 60.25, lastGood: '2026-12-08T20:00:00Z' },
  { id: 'd5', pct: 10, lastGood: null },
];
const LIVE = [
  { id: 'd1', gateway: 'gw-1', online: true, lastSeen: '2026-12-09T04:59:00Z' },
  { id: 'd2', gateway: 'gw-1', online: true, lastSeen: '2026-12-09T04:58:00Z' },
  { id: 'd3', gateway: 'gw-2', online: false, lastSeen: '2026-12-08T10:00:00Z' },
  { id: 'd4', gateway: 'gw-2', online: true, lastSeen: null },
  { id: 'd6', gateway: null, online: false, lastSeen: null },
];
const at = (iso: string): Date => new Date(iso);
let seq = 0;
const alarm = (over: Partial<AlarmRow>): AlarmRow => ({
  id: `a${String(++seq).padStart(4, '0')}`,
  deviceId: 'd2',
  priority: 'medium',
  state: 'cleared',
  startedAt: at('2026-12-02T10:00:00+05:00'),
  acknowledgedAt: at('2026-12-02T11:00:00+05:00'),
  shelvedUntil: null,
  suppressed: false,
  type: 'Voltage unbalance',
  message: 'Voltage unbalance on Press 1',
  ...over,
});
const ALARMS: AlarmRow[] = [
  alarm({ deviceId: 'd1', priority: 'high', state: 'active', acknowledgedAt: null }),
  alarm({ deviceId: 'd2', priority: 'high', state: 'cleared' }),
  alarm({ deviceId: 'd3', priority: 'medium', startedAt: at('2026-12-01T03:00:00+05:00') }),
  alarm({ deviceId: 'd4', priority: 'low', startedAt: at('2026-12-03T22:00:00+05:00') }),
  alarm({ deviceId: 'd5', priority: 'high', startedAt: at('2026-12-03T05:00:00+05:00') }),
  alarm({ deviceId: 'd6', priority: 'info', startedAt: at('2026-12-03T06:00:00+05:00') }),
  alarm({ deviceId: '', priority: 'low', type: 'Site alarm', message: 'Site-wide' }),
  alarm({
    deviceId: 'd2',
    priority: 'medium',
    state: 'active',
    shelvedUntil: new Date(SCOPE_NOW + 3_600_000),
    acknowledgedAt: null,
  }),
];

// ---------------------------------------------------------------------------------------------- port adapters
// (the only part that follows the port shape)

interface ScopeData {
  energyByDevice: Record<string, NodeEnergyDevice>;
  AVAILABILITY: { id: string; pct: number; lastGood: string | null }[];
  LIVE: { id: string; gateway: string | null; online: boolean; lastSeen: string | null }[];
  ALARMS: AlarmRow[];
  now: number;
}
const scopePorts = (h: HierarchySnapshot, d: ScopeData): ReportDataPorts => ({
  ...unusedPorts(),
  now: () => d.now,
  hierarchy: () => Promise.resolve(h),
  siteSettings: () => Promise.resolve({ contractMdiKw: null, emissionFactorKgPerKwh: 0.4573 }),
  deviceEnergy: (q) => {
    const dv = d.energyByDevice[q.deviceId] ?? null;
    return Promise.resolve({ device: dv, warnings: dv ? [] : [`Meter "${q.deviceId}": no kWh`] });
  },
  availability: () => Promise.resolve(d.AVAILABILITY),
  liveStatus: () => Promise.resolve(d.LIVE),
  alarmPage: (q) =>
    Promise.resolve({
      items: d.ALARMS.filter(
        (a) =>
          (!q.deviceIds || q.deviceIds.includes(a.deviceId)) &&
          a.startedAt.getTime() >= q.from.getTime() &&
          a.startedAt.getTime() < q.to.getTime(),
      ),
      next: null,
    }),
});

const SCOPE_BUILDERS = {
  data_health: dataHealthTemplate,
  alarm_summary: alarmSummaryTemplate,
  co2: co2Template,
};
const scopeRun = (
  t: keyof typeof SCOPE_BUILDERS,
  p: ReportParams,
  h: HierarchySnapshot = snapshot(),
) =>
  SCOPE_BUILDERS[t].build(
    scopePorts(h, { energyByDevice, AVAILABILITY, LIVE, ALARMS, now: SCOPE_NOW }),
    p,
    new AbortController().signal,
    WHO,
  );
for (const t of Object.keys(SCOPE_BUILDERS) as (keyof typeof SCOPE_BUILDERS)[]) {
  for (const [name, sources] of SCOPE_SOURCES)
    add(`${t}/${name}`, () => scopeRun(t, scopeParams({ template: t, sources })));
  for (const [name, sources] of [
    ['retired-only-area', [node('a3')]],
    ['retired-only-area-in-mix', [node('a3'), dev('d1')]],
  ] as [string, Src][])
    add(`${t}/${name}`, () =>
      scopeRun(t, scopeParams({ template: t, sources }), scopeRetiredOnlyArea()),
    );
  add(`${t}/this-month-preset`, () =>
    scopeRun(t, scopeParams({ template: t, period: 'this_month', from: undefined, to: undefined })),
  );
  add(`${t}/hourly-one-day`, () =>
    scopeRun(
      t,
      scopeParams({
        template: t,
        rollup: 'hour',
        from: '2026-12-02T00:00:00+05:00',
        to: '2026-12-03T00:00:00+05:00',
      }),
    ),
  );
  add(`${t}/custom-bad-range`, () =>
    scopeRun(
      t,
      scopeParams({
        template: t,
        from: '2026-12-03T00:00:00+05:00',
        to: '2026-12-01T00:00:00+05:00',
      }),
    ),
  );
}
void TMPL_NOW;

describe('report model goldens (B5.4u)', () => {
  it('reproduces the stored model of every case', async () => {
    const out: Record<string, unknown> = {};
    for (const c of cases) {
      try {
        out[c.id] = await c.run();
      } catch (e) {
        out[c.id] = { error: (e as Error).message };
      }
    }
    // JSON round trip: undefined fields are dropped the way the file stores them.
    const actual = JSON.parse(JSON.stringify(out)) as Record<string, unknown>;
    if (process.env.UPDATE_GOLDEN === '1') {
      writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 1)}\n`);
      return;
    }
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(actual)).toEqual(Object.keys(golden));
    for (const k of Object.keys(golden)) expect({ k, v: actual[k] }).toEqual({ k, v: golden[k] });
  });
});
