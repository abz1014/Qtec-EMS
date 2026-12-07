/**
 * The six system trends of the Trend Library (mockup `js/views/trends.js`). Every series reads the site
 * total meter through `node:<site>` (the API resolves the node to its Total meter, so nothing here names a
 * meter), or is a fixed reference line.
 */
export interface SeriesDef {
  name: string;
  /** Tag read from the site total meter; absent on a constant reference line. */
  tag?: string;
  /** Which point value to plot: the hour's average (default) or its maximum (demand peak). */
  field?: 'avg' | 'max';
  /** Constant reference value (nominal, limits, contract MDI). */
  constant?: number | 'contractMdi';
  color?: string;
  dashed?: boolean;
  area?: boolean;
  unit?: string;
  dp: number;
  /** 1 = right axis. */
  axis?: 0 | 1;
}

export interface SystemTrend {
  id: string;
  title: string;
  yName: string;
  y2Name?: string;
  unit: string;
  yAxis?: { min?: number; max?: number };
  series: SeriesDef[];
}

export const SYSTEM_TRENDS: SystemTrend[] = [
  {
    id: 'site-load',
    title: 'Site Load',
    yName: 'kW',
    unit: 'kW',
    series: [{ name: 'Site load', tag: 'p_total', unit: 'kW', dp: 0 }],
  },
  {
    id: 'site-voltage',
    title: 'Site Voltages L-N',
    yName: 'V',
    unit: 'V',
    yAxis: { min: 195, max: 265 },
    series: [
      { name: 'L1-N', tag: 'v_an', unit: 'V', dp: 1, color: '#DA5A5A' },
      { name: 'L2-N', tag: 'v_bn', unit: 'V', dp: 1, color: '#E6A423' },
      { name: 'L3-N', tag: 'v_cn', unit: 'V', dp: 1, color: '#3E78C2' },
      { name: 'Nominal 230 V', constant: 230, unit: 'V', dp: 0, color: '#6b7280', dashed: true },
      { name: '+10 % (253 V)', constant: 253, unit: 'V', dp: 0, color: '#DA5A5A', dashed: true },
      { name: '-10 % (207 V)', constant: 207, unit: 'V', dp: 0, color: '#DA5A5A', dashed: true },
    ],
  },
  {
    id: 'current-phase',
    title: 'Current per Phase',
    yName: 'A',
    unit: 'A',
    series: [
      { name: 'L1', tag: 'i_a', unit: 'A', dp: 0, color: '#DA5A5A' },
      { name: 'L2', tag: 'i_b', unit: 'A', dp: 0, color: '#E6A423' },
      { name: 'L3', tag: 'i_c', unit: 'A', dp: 0, color: '#3E78C2' },
      { name: 'N', tag: 'i_n', unit: 'A', dp: 0, color: '#6B7788' },
    ],
  },
  {
    id: 'pf-reactive',
    title: 'PF & Reactive',
    yName: 'PF',
    y2Name: 'kvar',
    unit: '',
    yAxis: { min: 0.6, max: 1 },
    series: [
      { name: 'Power factor', tag: 'pf_total', dp: 2, color: '#2E9E48', axis: 0 },
      { name: 'Reactive power', tag: 'q_total', unit: 'kvar', dp: 0, color: '#8A63C9', axis: 1 },
    ],
  },
  {
    id: 'demand-mdi',
    title: 'Demand vs MDI',
    yName: 'kW',
    unit: 'kW',
    series: [
      {
        name: '15-min demand (hourly peak)',
        tag: 'p_total',
        field: 'max',
        unit: 'kW',
        dp: 0,
        color: '#2E9E48',
        area: true,
      },
      {
        name: 'Contract MDI',
        constant: 'contractMdi',
        unit: 'kW',
        dp: 0,
        color: '#DA5A5A',
        dashed: true,
      },
    ],
  },
];

export const SYSTEM_TREND_IDS = [...SYSTEM_TRENDS.map((t) => t.id), 'energy-meter', 'new'] as const;

export const systemTrend = (id: string): SystemTrend | undefined =>
  SYSTEM_TRENDS.find((t) => t.id === id);

/** `series=` value of the batch call for the data series of a trend (reference lines are not requested). */
export function seriesParam(def: SystemTrend, siteId: string): string {
  return def.series
    .filter((s) => s.tag)
    .map((s) => `node:${siteId}:${s.tag}${s.axis === 1 ? ':right' : ''}`)
    .join(',');
}

/** Legend name of a series once the contract MDI is known. */
export function seriesName(s: SeriesDef, mdiKw: number | null): string {
  return s.constant === 'contractMdi' ? `Contract MDI ${mdiKw ?? '-'} kW` : s.name;
}
