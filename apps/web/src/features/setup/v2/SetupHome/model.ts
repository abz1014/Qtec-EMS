import {
  ALARM_KINDS,
  isTariffConfigured,
  type AlarmKind,
  type AlarmRule,
  type AlarmRuleV2Dto,
  type HierarchyNode,
  type HierarchyResponse,
  type TariffDoc,
  type UserDto,
  type WeatherLocation,
  resolveLimit,
  type LimitName,
  type SiteLimits,
} from '@qtech-ems/contracts';
import { billWords, NOT_ON_SQL_SERVER } from '../bill/model';

const NUM = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 3 });
/** `en-PK` grouping, e.g. 1,100. */
export const fmtNum = (n: number): string => NUM.format(n);
const pad2 = (n: number) => String(n).padStart(2, '0');

export interface TreeRow {
  id: string;
  /** Label shown small and upper case: utility, transformer, incomer, area, feeder, meter. */
  type: string;
  name: string;
  depth: number;
  retired: boolean;
  isTotal: boolean;
  offline: boolean;
}

const typeOf = (n: HierarchyNode): string =>
  n.kind === 'supply' ? 'utility' : n.kind === 'meter' && n.isTotal ? 'incomer' : n.kind;

/**
 * Rows of the Hierarchy card (mockup `set-tree`): the site tree depth first, without the site root row.
 * `offlineDeviceIds` marks meters whose device is not reporting; retired meters come from the hierarchy.
 */
export function treeRows(
  h: HierarchyResponse,
  offlineDeviceIds: ReadonlySet<string> = new Set(),
): TreeRow[] {
  const retired = new Set(h.retired.map((r) => r.nodeId));
  const hasSiteRoot = h.nodes.some((n) => n.kind === 'site');
  return h.nodes
    .filter((n) => n.kind !== 'site')
    .map((n) => ({
      id: n.id,
      type: typeOf(n),
      name: n.name,
      depth: Math.max(0, n.depth - (hasSiteRoot ? 1 : 0)),
      retired: retired.has(n.id),
      isTotal: n.isTotal,
      offline: n.deviceId !== null && offlineDeviceIds.has(n.deviceId),
    }));
}

export interface TariffRow {
  component: string;
  window: string;
  rate: string;
}

const rate = (v: number | null, unit: string): string =>
  v === null ? 'Not set' : `${fmtNum(v)} ${unit}`;

/** Rows of the tariff table in Site settings. Unset rates read "Not set". */
export function tariffRows(t: TariffDoc | null | undefined): TariffRow[] {
  const doc = t;
  const windows = doc?.peakWindows.length
    ? doc.peakWindows.map((w) => `${pad2(w.startHour)}:00 - ${pad2(w.endHour)}:00`).join(', ')
    : 'Not set';
  return [
    {
      component: 'Off-peak energy',
      window: 'All other hours',
      rate: rate(doc?.offPeakRatePerKwh ?? null, 'PKR/kWh'),
    },
    {
      component: 'Peak energy',
      window: windows,
      rate: rate(doc?.peakRatePerKwh ?? null, 'PKR/kWh'),
    },
    {
      component: 'MDI charge',
      window: 'Monthly peak kW',
      rate: rate(doc?.mdiRatePerKw ?? null, 'PKR/kW'),
    },
    {
      component: 'Fixed charge',
      window: 'Per month',
      rate: rate(doc?.fixedChargePerMonth ?? null, 'PKR'),
    },
  ];
}

export interface RuleRow {
  id: string;
  rule: string;
  condition: string;
  priority: string;
  enabled: boolean;
}

const RULE_LABEL: Record<AlarmKind, string> = {
  voltage_ln: 'Voltage L-N',
  frequency: 'Frequency',
  power_factor: 'Power factor',
  demand_mdi: 'Demand / MDI',
  comm_loss: 'Communication loss',
};

const PRIORITY_TEXT: Record<string, string> = { high: 'High', medium: 'Medium', low: 'Low' };

/** A demand rule document read as a W5 row, with what a W5 row cannot hold. */
type DemandRow = AlarmRule & { highPct?: number; alarmPriority?: string };

/** "30 s" / "5 min" / "1 h". */
export function delayText(s: number): string {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.round((s / 3600) * 10) / 10} h`;
}

export function ruleCondition(
  r: AlarmRule,
  contractMdiKw: number | null | undefined,
  site?: Partial<SiteLimits>,
): string {
  const p = r.params;
  // N-12: a rule with every value empty warns at the first limit and alarms at the second
  const two = Object.values(p).every((v) => v === null || v === undefined);
  const of = (n: LimitName) => resolveLimit(n, site).value;
  switch (r.kind) {
    case 'voltage_ln': {
      const band = (tol: number) => `${fmtNum(100 - tol)} % to ${fmtNum(100 + tol)} %`;
      const tol = p.tolPct ?? of('voltageAlarmPct');
      const warn = two && of('voltageWarnPct') < tol;
      return `Outside ${band(tol)} of nominal${warn ? ` (warning outside ${band(of('voltageWarnPct'))})` : ''}`;
    }
    case 'frequency': {
      const nom = p.nominalHz ?? of('freqNominalHz');
      const band = (tol: number) => `${fmtNum(nom - tol)} to ${fmtNum(nom + tol)} Hz`;
      if (!two) return `Outside ${band(p.tolHz ?? of('freqWarnHz'))}`;
      const warn = of('freqWarnHz') < of('freqAlarmHz');
      return `Outside ${band(of('freqAlarmHz'))}${warn ? ` (warning outside ${band(of('freqWarnHz'))})` : ''}`;
    }
    case 'power_factor': {
      const min = p.min ?? of('pfAlarmMin');
      const warn = two && of('pfWarnMin') > min;
      return `Below ${fmtNum(min)}${r.raiseDelayS > 0 ? ` for ${delayText(r.raiseDelayS)}` : ''}${warn ? ` (warning below ${fmtNum(of('pfWarnMin'))})` : ''}`;
    }
    case 'demand_mdi': {
      // a demand rule document with only "Alarm at" also warns, at the site's alarm value
      const doc = r as DemandRow;
      const own = doc.highPct;
      const pct = own ?? p.pct ?? of('mdiAlarmPct');
      const at = own === undefined ? of('mdiWarnPct') : of('mdiAlarmPct');
      const warn = two && at < pct;
      const note = warn
        ? ` (warning above ${fmtNum(at)} %; the alarm is ${PRIORITY_TEXT[doc.alarmPriority ?? 'high']})`
        : '';
      return contractMdiKw
        ? `Above ${fmtNum(pct)} % of ${fmtNum(contractMdiKw)} kW (${fmtNum((pct / 100) * contractMdiKw)} kW)${note}`
        : `Above ${fmtNum(pct)} % of the contract MDI (not set)${note}`;
    }
    default:
      return `No reply for ${delayText(r.raiseDelayS)}`;
  }
}

/**
 * The site-wide demand rule documents (B2.6w: the demand rule is no longer a W5 rule), shaped like a W5 demand rule
 * so the card reads them the same way. A rule on a part of the plant is not listed here.
 */
export function demandDocRules(docs: readonly AlarmRuleV2Dto[] | undefined): DemandRow[] {
  return (docs ?? [])
    .filter((d) => d.type === 'demand_mdi' && !d.legacy && !d.builtIn && d.scopeNodeId === null)
    .map((d) => {
      const doc = d.doc as {
        warnPct?: unknown;
        highPct?: unknown;
        highPriority?: unknown;
        delayOnS?: unknown;
        delayOffS?: unknown;
      };
      const num = (v: unknown, fallback: number) => (typeof v === 'number' ? v : fallback);
      return {
        id: d.id,
        siteId: d.siteId,
        kind: 'demand_mdi',
        scopeNodeId: null,
        enabled: d.enabled,
        priority: d.priority as AlarmRule['priority'],
        params: { pct: typeof doc.warnPct === 'number' ? doc.warnPct : null },
        ...(typeof doc.warnPct !== 'number' && typeof doc.highPct === 'number'
          ? { highPct: doc.highPct }
          : {}),
        ...(typeof doc.highPriority === 'string' ? { alarmPriority: doc.highPriority } : {}),
        raiseDelayS: num(doc.delayOnS, 5),
        clearDelayS: num(doc.delayOffS, 30),
        updatedAt: d.updatedAt ?? '',
      };
    });
}

/** Rows of the Alarm rules card, in the fixed kind order (W5 rules plus the site-wide demand document rules). */
export function ruleRows(
  rules: readonly AlarmRule[],
  contractMdiKw: number | null | undefined,
  demandDocs: readonly AlarmRule[] = [],
  site?: Partial<SiteLimits>,
): RuleRow[] {
  const order = (k: AlarmKind) => ALARM_KINDS.indexOf(k);
  return [...rules, ...demandDocs]
    .sort((a, b) => order(a.kind) - order(b.kind))
    .map((r) => ({
      id: r.id,
      rule: RULE_LABEL[r.kind],
      condition: ruleCondition(r, contractMdiKw, site),
      priority: PRIORITY_TEXT[r.priority] ?? r.priority,
      enabled: r.enabled,
    }));
}

export const userStatus = (
  u: Pick<UserDto, 'disabled' | 'lockedUntil'>,
  now = Date.now(),
): 'Active' | 'Disabled' | 'Locked' =>
  u.disabled ? 'Disabled' : u.lockedUntil && Date.parse(u.lockedUntil) > now ? 'Locked' : 'Active';

/** The accounts the Users card lists: active ones first, at most four (the full list is on the Users page). */
export function usersForCard<T extends Pick<UserDto, 'disabled' | 'lockedUntil'>>(
  users: readonly T[],
  max = 4,
): T[] {
  const rank = (u: T) => (userStatus(u) === 'Active' ? 0 : 1);
  return [...users].sort((a, b) => rank(a) - rank(b)).slice(0, max);
}

export type TileState = 'ready' | 'not_set' | 'preview';

export interface TileModel {
  id:
    'supply' | 'bill' | 'tariff' | 'production' | 'weather' | 'audit' | 'security' | 'kpi' | 'held';
  title: string;
  /** Route the tile opens; null for a preview tile. */
  to: string | null;
  /** Current value, or "Not set". */
  value: string;
  description: string;
  state: TileState;
  /** Text of the Preview pill. */
  badge?: string;
  /** Needs this permission (the tile is hidden without it). */
  permission?: 'audit.read' | 'security.manage';
}

export interface TileInputs {
  supplyNames: readonly string[];
  tariff: TariffDoc | null | undefined;
  weather: WeatherLocation | null | undefined;
  /** False while a value is still loading: the tile shows an em dash rather than "Not set". */
  loaded: { supply: boolean; tariff: boolean; weather: boolean };
  /** How many KPI input entries are stored; undefined while loading (B5.7a). */
  kpiEntries?: number;
  /** The utility connections of the site (F-4); undefined while loading or where they are not available. */
  bills?: readonly { currentBill: { startDate: string; lastDate: string } }[];
  /** SQL Server: there are no utility connections. */
  billsUnavailable?: boolean;
  /** The running rule of the production calendar (F-1); undefined while loading. */
  productionDay?: { dayStart: string; shifts: number };
}

/** The seven tiles after the mockup's four cards (DEV-013). */
export function tileModels(i: TileInputs): TileModel[] {
  const dash = '—';
  const tariffSet = isTariffConfigured(i.tariff);
  const tariffValue = !i.loaded.tariff
    ? dash
    : tariffSet && i.tariff
      ? `Off-peak ${fmtNum(i.tariff.offPeakRatePerKwh ?? 0)} PKR/kWh${i.tariff.peakRatePerKwh !== null ? `, peak ${fmtNum(i.tariff.peakRatePerKwh)}` : ''}`
      : 'Not set';
  const supplyValue = !i.loaded.supply
    ? dash
    : i.supplyNames.length
      ? i.supplyNames.join(' > ')
      : 'Not set';
  const weatherValue = !i.loaded.weather ? dash : i.weather ? i.weather.name : 'Not set';
  const kpiValue =
    i.kpiEntries === undefined
      ? dash
      : i.kpiEntries > 0
        ? `${i.kpiEntries} ${i.kpiEntries === 1 ? 'entry' : 'entries'}`
        : 'Not set';
  const st = (set: boolean, loaded: boolean): TileState => (!loaded || set ? 'ready' : 'not_set');
  return [
    {
      id: 'supply',
      title: 'Supply & transformer',
      to: '/setup/hierarchy',
      value: supplyValue,
      description: 'The utility supply and transformer feeding the site, in the hierarchy editor.',
      state: st(i.supplyNames.length > 0, i.loaded.supply),
    },
    {
      id: 'bill',
      title: 'Utility connection (bill)',
      to: '/setup/utility-connection',
      value: i.billsUnavailable
        ? NOT_ON_SQL_SERVER
        : !i.bills
          ? dash
          : i.bills.length === 1
            ? `This bill: ${billWords(i.bills[0]!.currentBill)}`
            : `${i.bills.length} connections`,
      description: 'Main meters, bill dates and sanctioned load of each electricity bill.',
      state: 'ready',
    },
    {
      id: 'tariff',
      title: 'Tariff',
      to: '/setup/tariff',
      value: tariffValue,
      description: 'Peak hours and PKR rates used by the cost gadgets.',
      state: st(tariffSet, i.loaded.tariff),
    },
    {
      id: 'production',
      title: 'Production day and shifts',
      to: '/setup/production-day',
      value: i.productionDay
        ? `Day starts ${i.productionDay.dayStart}, ${i.productionDay.shifts} ${i.productionDay.shifts === 1 ? 'shift' : 'shifts'}`
        : dash,
      description:
        'When the production day starts and how it splits into shifts. "Today" follows it.',
      state: 'ready',
    },
    {
      id: 'weather',
      title: 'Weather location',
      to: '/setup/weather',
      value: weatherValue,
      description: 'Where the weather tile and the one-line temperature come from.',
      state: st(!!i.weather, i.loaded.weather),
    },
    {
      id: 'audit',
      title: 'Audit',
      to: '/setup/audit',
      value: 'Audit log',
      description: 'Who changed what and when, with filters and CSV export.',
      state: 'ready',
      permission: 'audit.read',
    },
    {
      id: 'security',
      title: 'Security',
      to: '/setup/security',
      value: 'Passwords and sessions',
      description: 'Password rules, lockout, session limit and data retention.',
      state: 'ready',
      permission: 'security.manage',
    },
    {
      id: 'kpi',
      title: 'KPI inputs',
      to: '/setup/kpi-inputs',
      value: kpiValue,
      description: 'Production and area figures for energy intensity KPIs.',
      state: st((i.kpiEntries ?? 0) > 0, i.kpiEntries !== undefined),
    },
  ];
}
