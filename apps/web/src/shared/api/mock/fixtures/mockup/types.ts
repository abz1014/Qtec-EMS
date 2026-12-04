/**
 * Data shapes of the mockup fixture (port of demo-run/mockups/js/data/demo-data.js).
 * TODO(X0.1): move to contracts - every type in this file is local until the contracts task lands.
 * Time convention: every timestamp is Asia/Karachi (PKT) wall-clock stored as UTC ms. Ranges are [from, to).
 */

/** TODO(X0.1): move to contracts */
export type Grain = 'hour' | 'day' | 'week' | 'month' | 'year' | 'total';
/** TODO(X0.1): move to contracts */
export type NodeType = 'utility' | 'transformer' | 'incomer' | 'area' | 'meter';
/** TODO(X0.1): move to contracts */
export type LoadShape = 'shift' | 'hvac' | 'lighting' | 'pump' | 'warehouse';
/** TODO(X0.1): move to contracts. Empty (null/undefined/[]) means the site total meter. */
export type Selection = string | readonly string[] | null | undefined;

/** TODO(X0.1): move to contracts */
export interface MockupNode {
  id: string;
  name: string;
  type: NodeType;
  parent: string | null;
  children: string[];
  isTotal?: boolean;
  metered?: boolean;
  meter?: boolean;
  retired?: boolean;
  offline?: boolean;
  icon?: string;
  shape?: LoadShape;
  kw?: number;
  pf?: number;
  idx?: number;
  unit?: number;
  gateway?: string;
}

/** TODO(X0.1): move to contracts */
export interface MockupTreeNode {
  id: string;
  name: string;
  type: NodeType;
  isTotal: boolean;
  meter: boolean;
  retired: boolean;
  icon: string | null;
  online: boolean | null;
  children: MockupTreeNode[];
}

/** TODO(X0.1): move to contracts */
export interface MockupMeterInfo {
  id: string;
  name: string;
  parent: string | null;
  area: string;
  icon: string | undefined;
  isTotal: boolean;
  retired: boolean;
  online: boolean;
  unit: number | undefined;
  gateway: string | undefined;
  model: string;
  lastSeen: number | null;
}

/** TODO(X0.1): move to contracts */
export interface MockupTariff {
  currency: 'PKR';
  offpeakRate: number;
  peakRate: number;
  peakHours: [number, number];
  mdiRatePerKw: number;
  fixedPerMonth: number;
}

/** TODO(X0.1): move to contracts. v is null for bins with no data yet. */
export interface EnergyBin {
  t: number;
  label: string;
  t0: number;
  t1: number;
  v: number | null;
}
/** TODO(X0.1): move to contracts */
export interface PeakBin {
  t: number;
  label: string;
  t0: number;
  t1: number;
  v: number | null;
  at: number | null;
}
/** TODO(X0.1): move to contracts */
export interface CostParts {
  offpeak: number;
  peak: number;
  mdi: number;
  fixed: number;
  total: number;
}
/** TODO(X0.1): move to contracts */
export interface CostBin extends CostParts {
  t: number;
  label: string;
  t0: number;
  t1: number;
}

/** TODO(X0.1): move to contracts */
export interface MockupLive {
  kW: number;
  VLL: number;
  VLN: number[];
  I: number[];
  PF: number;
  Hz: number;
  online: boolean;
  lastSeen: number;
}

/** TODO(X0.1): move to contracts */
export type AlarmPriority = 'H' | 'M' | 'L';
/** TODO(X0.1): move to contracts */
export type AlarmType =
  'voltage_ln' | 'frequency' | 'power_factor' | 'demand_mdi' | 'comm_loss' | 'system';
/** TODO(X0.1): move to contracts */
export interface MockupAlarm {
  id: string;
  kind: 'alarm' | 'event';
  type: AlarmType;
  typeLabel: string;
  meterId: string | null;
  meterName: string;
  priority: AlarmPriority;
  time: number;
  active: boolean;
  acked: boolean;
  ackedBy?: string;
  ackedAt?: number;
  clearedAt?: number;
  message: string;
  value: number | null;
  limit: number | null;
  unit: string;
  durationS?: number;
  magnitudePct?: number;
}
/** TODO(X0.1): move to contracts */
export interface AlarmFilter {
  kind?: 'alarm' | 'event';
  active?: boolean;
  acked?: boolean;
  priority?: AlarmPriority;
  type?: AlarmType;
  meterId?: string;
  from?: number;
  to?: number;
  limit?: number;
}

/** TODO(X0.1): move to contracts */
export interface MockupWeather {
  location: string;
  condition: string;
  icon: string;
  tempC: number;
  feelsC: number;
  windKmh: number;
  windDirDeg: number;
  windDirLabel: string;
  today: { high: number; low: number };
  yesterday: { high: number; low: number };
  tomorrow: { high: number; low: number };
  rainChancePct: number;
  yesterdayRainMm: number;
  updatedMinAgo: number;
}

/** TODO(X0.1): move to contracts */
export interface SelfCheckResult {
  ok: boolean;
  details: { name: string; ok: boolean; info: string }[];
}
