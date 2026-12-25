import { describe, expect, it } from 'vitest';
import { EMPTY_TARIFF, type AlarmRule, type HierarchyResponse } from '@qtech-ems/contracts';
import {
  demandDocRules,
  ruleRows,
  tariffRows,
  tileModels,
  treeRows,
  userStatus,
  usersForCard,
} from './model';

const node = (id: string, parentId: string | null, kind: string, depth: number, extra = {}) => ({
  id,
  parentId,
  kind,
  name: id,
  deviceId: null,
  isTotal: false,
  sortOrder: 0,
  path: `/${id}/`,
  depth,
  ...extra,
});
const H = {
  siteId: 's',
  revision: 1,
  nodes: [
    node('site', null, 'site', 0),
    node('sup', 'site', 'supply', 1),
    node('trf', 'sup', 'transformer', 2),
    node('inc', 'trf', 'meter', 3, { isTotal: true, deviceId: 'd1' }),
    node('m1', 'trf', 'meter', 3, { deviceId: 'd2' }),
    node('m2', 'trf', 'meter', 3, { deviceId: 'd3' }),
  ],
  unassigned: [],
  retired: [{ id: 'd3', name: 'm2', enabled: false, nodeId: 'm2' }],
} as unknown as HierarchyResponse;

describe('treeRows', () => {
  it('drops the site root, labels utility and incomer, flags retired and offline', () => {
    const rows = treeRows(H, new Set(['d2']));
    expect(rows.map((r) => [r.type, r.depth])).toEqual([
      ['utility', 0],
      ['transformer', 1],
      ['incomer', 2],
      ['meter', 2],
      ['meter', 2],
    ]);
    expect(rows[2]!.isTotal).toBe(true);
    expect(rows[3]!.offline).toBe(true);
    expect(rows[4]!.retired).toBe(true);
  });
});

describe('tariffRows', () => {
  it('reads Not set for an empty tariff', () => {
    expect(tariffRows(EMPTY_TARIFF).map((r) => r.rate)).toEqual([
      'Not set',
      'Not set',
      'Not set',
      'Not set',
    ]);
  });
  it('formats rates and the peak window', () => {
    const rows = tariffRows({
      ...EMPTY_TARIFF,
      peakWindows: [{ startHour: 18, endHour: 22 }],
      peakRatePerKwh: 41,
      offPeakRatePerKwh: 32,
      mdiRatePerKw: 1250,
      fixedChargePerMonth: 150000,
    });
    expect(rows[1]).toMatchObject({ window: '18:00 - 22:00', rate: '41 PKR/kWh' });
    expect(rows[3]!.rate).toBe('150,000 PKR');
  });
});

describe('ruleRows', () => {
  const rule = (
    kind: AlarmRule['kind'],
    params = {},
    priority: AlarmRule['priority'] = 'high',
  ): AlarmRule => ({
    id: kind,
    siteId: 's',
    kind,
    scopeNodeId: null,
    enabled: true,
    priority,
    params,
    raiseDelayS: 300,
    clearDelayS: 10,
    updatedAt: '',
  });
  it('names both levels of a rule with every value empty (N-12)', () => {
    const text = (kind: AlarmRule['kind'], params = {}) =>
      ruleRows([rule(kind, params)], 1000)[0]!.condition;
    expect(text('voltage_ln', { nominalV: null, tolPct: null })).toBe(
      'Outside 90 % to 110 % of nominal (warning outside 94 % to 106 %)',
    );
    expect(text('frequency')).toBe('Outside 49 to 51 Hz (warning outside 49.5 to 50.5 Hz)');
    expect(text('power_factor')).toBe('Below 0.9 for 5 min (warning below 0.92)');
    expect(text('demand_mdi')).toBe(
      'Above 90 % of 1,000 kW (900 kW) (warning above 85 %; the alarm is High)',
    );
  });
  it('a demand rule with only "Alarm at" typed also warns at the site alarm value', () => {
    const doc = { id: 'd', type: 'demand_mdi', priority: 'medium', doc: { highPct: 95 } };
    const rows = demandDocRules([{ ...doc, scopeNodeId: null } as never]);
    expect(ruleRows([], 1000, rows)[0]!.condition).toBe(
      'Above 95 % of 1,000 kW (950 kW) (warning above 90 %; the alarm is High)',
    );
  });
  it('words each condition and keeps the kind order', () => {
    const rows = ruleRows(
      [rule('comm_loss'), rule('demand_mdi', { pct: 90 }), rule('voltage_ln', { tolPct: 10 })],
      1100,
    );
    expect(rows.map((r) => r.rule)).toEqual(['Voltage L-N', 'Demand / MDI', 'Communication loss']);
    expect(rows[0]!.condition).toBe('Outside 90 % to 110 % of nominal');
    expect(rows[1]!.condition).toBe('Above 90 % of 1,100 kW (990 kW)');
    expect(rows[2]!.condition).toBe('No reply for 5 min');
  });
  it('says so when the contract MDI is not set', () => {
    expect(ruleRows([rule('demand_mdi')], null)[0]!.condition).toContain('not set');
    // a rule that leaves its value empty reads the site's "Limits and targets"
    expect(ruleRows([rule('demand_mdi')], 1000, [], { mdiAlarmPct: 80 })[0]!.condition).toContain(
      'Above 80 %',
    );
  });
  it('lists the site-wide demand document rule between power factor and comm loss (B2.6w)', () => {
    const doc = (over: Record<string, unknown> = {}) =>
      ({
        id: 'd1',
        siteId: 's',
        name: 'Site demand (MDI)',
        type: 'demand_mdi',
        category: 'energy',
        enabled: true,
        priority: 'medium',
        scopeNodeId: null,
        doc: { warnPct: 85, delayOnS: 5, delayOffS: 30 },
        revision: 1,
        builtIn: false,
        legacy: false,
        updatedAt: null,
        ...over,
      }) as never;
    const docs = demandDocRules([
      doc(),
      doc({ id: 'd2', scopeNodeId: 'area' }),
      doc({ id: 'd3', legacy: true }),
      doc({ id: 'd4', type: 'threshold' }),
    ]);
    expect(docs.map((d) => d.id)).toEqual(['d1']);
    const rows = ruleRows([rule('comm_loss'), rule('power_factor')], 1100, docs);
    expect(rows.map((r) => r.rule)).toEqual(['Power factor', 'Demand / MDI', 'Communication loss']);
    expect(rows[1]!.condition).toBe('Above 85 % of 1,100 kW (935 kW)');
    expect(demandDocRules(undefined)).toEqual([]);
  });
});

describe('userStatus', () => {
  it('disabled, locked, active', () => {
    expect(userStatus({ disabled: true, lockedUntil: null })).toBe('Disabled');
    expect(userStatus({ disabled: false, lockedUntil: '2999-01-01T00:00:00Z' })).toBe('Locked');
    expect(userStatus({ disabled: false, lockedUntil: null })).toBe('Active');
  });
});

describe('usersForCard', () => {
  it('lists active accounts first and at most four', () => {
    const u = (id: string, disabled = false) => ({ id, disabled, lockedUntil: null });
    const out = usersForCard([u('a', true), u('b'), u('c'), u('d'), u('e'), u('f')]);
    expect(out.map((x) => x.id)).toEqual(['b', 'c', 'd', 'e']);
  });
});

describe('tileModels', () => {
  it('says on the bill tile that SQL Server has no such page', () => {
    const t = tileModels({
      supplyNames: [],
      tariff: undefined,
      weather: undefined,
      loaded: { supply: true, tariff: true, weather: true },
      billsUnavailable: true,
    });
    expect(t.find((x) => x.id === 'bill')!.value).toBe(
      'This page is not available on this installation (SQL Server).',
    );
  });

  const base = {
    supplyNames: [],
    tariff: EMPTY_TARIFF,
    weather: null,
    loaded: { supply: true, tariff: true, weather: true },
  };
  it('unset values read Not set and link to the pages', () => {
    const t = tileModels(base);
    expect(t.map((x) => x.id)).toEqual([
      'supply',
      'bill',
      'tariff',
      'production',
      'weather',
      'audit',
      'security',
      'kpi',
    ]);
    expect(t.find((x) => x.id === 'tariff')).toMatchObject({
      value: 'Not set',
      state: 'not_set',
      to: '/setup/tariff',
    });
    expect(t.find((x) => x.id === 'weather')).toMatchObject({
      value: 'Not set',
      to: '/setup/weather',
    });
    expect(t.find((x) => x.id === 'supply')).toMatchObject({
      to: '/setup/hierarchy',
      value: 'Not set',
    });
  });
  it('shows current values', () => {
    const t = tileModels({
      supplyNames: ['Utility 11 kV', 'Transformer 11/0.4 kV'],
      tariff: { ...EMPTY_TARIFF, offPeakRatePerKwh: 32 },
      weather: { name: 'Lahore', latitude: 31.5, longitude: 74.3 },
      loaded: { supply: true, tariff: true, weather: true },
    });
    expect(t.find((x) => x.id === 'tariff')!.value).toBe('Off-peak 32 PKR/kWh');
    expect(t.find((x) => x.id === 'weather')!.value).toBe('Lahore');
    expect(t.find((x) => x.id === 'supply')!.value).toBe('Utility 11 kV > Transformer 11/0.4 kV');
  });
  it('audit and security are admin only and link to their pages', () => {
    const t = tileModels(base);
    expect(t.find((x) => x.id === 'audit')!.permission).toBe('audit.read');
    expect(t.find((x) => x.id === 'security')).toMatchObject({
      permission: 'security.manage',
      to: '/setup/security',
      state: 'ready',
    });
    expect(t.every((x) => x.state !== 'preview' && x.to !== null)).toBe(true);
  });
  it('KPI inputs is a live link that shows the entry count', () => {
    const kpi = (n?: number) => tileModels({ ...base, kpiEntries: n }).find((x) => x.id === 'kpi')!;
    expect(kpi()).toMatchObject({ to: '/setup/kpi-inputs', value: '—', state: 'ready' });
    expect(kpi(0)).toMatchObject({ value: 'Not set', state: 'not_set', to: '/setup/kpi-inputs' });
    expect(kpi(1)).toMatchObject({ value: '1 entry', state: 'ready' });
    expect(kpi(3).value).toBe('3 entries');
    expect(kpi(3).badge).toBeUndefined();
  });
  it('a loading value shows a dash, not Not set', () => {
    expect(
      tileModels({ ...base, loaded: { supply: false, tariff: false, weather: false } })[1]!.value,
    ).toBe('—');
  });
});
