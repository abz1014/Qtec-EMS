import {
  savedAverageFigure,
  unallocatedNote,
  type EnergyUsageReportDoc,
  type ReportModel,
} from '@qtech-ems/contracts';
import { siteDate } from '@/design/gadget/periodText';
import { sitePartsOf } from '@/features/energy/model';
import type { EnergyGrain } from '@/shared/api/types';

export type Cell = string | number | null;

export interface ReportKpi {
  l: string;
  v: string;
  u: string;
  n?: string;
}

export type ReportChart =
  | {
      kind: 'bar' | 'line' | 'stackedBar';
      categories: string[];
      series: { name: string; data: (number | null)[]; color?: string }[];
      yName: string;
      unit?: string;
      limit?: { value: number; label: string };
      legend?: boolean;
    }
  | { kind: 'hbar'; categories: string[]; values: number[]; unit: string };

/** What a report document shows: the same shape for the real Energy Usage and for the sample bodies. */
export interface ReportView {
  kpis: ReportKpi[];
  chart: ReportChart;
  headers: string[];
  rows: Cell[][];
  totalRow?: Cell[];
  /** Index of a percentage column: the cells stay numbers (CSV) and show through shareText on screen. */
  shareCol?: number;
  sub?: { title: string; headers: string[]; rows: Cell[][] };
  /**
   * Set when the table has one column per source: it is then shown as several tables of at most this many source
   * columns, each with the first column, so that no column is cut off on paper.
   */
  columnsPerTable?: number;
  /** Further sub-tables of a server model, shown after `sub`. */
  moreSubs?: { title: string; headers: string[]; rows: Cell[][] }[];
  /** Plain-language data-quality notes (retired meters, gaps); empty when everything is complete. */
  notes: string[];
}

export interface ReportMeta {
  title: string;
  preview: boolean;
  /** The body is a fixed sample (a run saved before the server engine), not real data. */
  sample?: boolean;
  siteName: string;
  /** "Generated 03 Dec 2026 21:16 (Pakistan Time)" */
  generatedText: string;
  sourcesText: string;
  periodText: string;
  /** A line under the period: see `reportMidnightNote`. */
  periodNote?: string | null;
  rollupText: string;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** Bucket label of the report tables and charts: "09:00", "04 Nov", "Nov" (mockup `labelOf`). */
export function bucketText(
  ms: number,
  grain: EnergyGrain,
  opts: { multiDay?: boolean; multiYear?: boolean } = {},
): string {
  const p = sitePartsOf(ms);
  if (grain === 'hour')
    return opts.multiDay ? `${p2(p.d)} ${MON[p.m]} ${p2(p.h)}:00` : `${p2(p.h)}:00`;
  if (grain === 'day') return `${p2(p.d)} ${MON[p.m]}`;
  return opts.multiYear ? `${MON[p.m]} ${p.y}` : MON[p.m]!;
}

export const rollupText = (g: EnergyGrain) =>
  g === 'hour' ? 'Hourly' : g === 'day' ? 'Daily' : 'Monthly';

/** "Thu 03 Dec 2026 21:16" in site time, for the Generated line and Saved Reports. */
export function dateTimeText(ms: number): string {
  const p = sitePartsOf(ms);
  return `${siteDate(ms)} ${p2(p.h)}:${p2(new Date(ms + 5 * 3_600_000).getUTCMinutes())}`;
}

/** Table cell text of the mockup: integers plain, others to 3 decimals under 10 and 1 above. */
export function cellText(c: Cell): string {
  if (c === null) return '-';
  if (typeof c === 'string') return c;
  const dp = c % 1 ? (Math.abs(c) < 10 ? 3 : 1) : 0;
  return c.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

/** A part as a percentage of the total (full precision); null for no data or a total that is zero, negative or missing. */
export function sharePct(part: number | null, total: number | null): number | null {
  if (part === null || total === null || !(total > 0)) return null;
  return (100 * part) / total;
}

/** On-screen share text: 1 decimal; "<0.1" for a tiny positive share (a negative share prints its signed value; one that rounds to zero prints "0.0"); ">99.9" for a part that is not the whole; dash for none. */
export function shareText(pct: number | null): string {
  if (pct === null) return '-';
  // A negative share that rounds to zero prints "0.0", never "-0.0".
  if (pct <= 0 && pct > -0.05) return '0.0';
  if (pct > 0 && pct < 0.05) return '<0.1';
  if (pct < 100 && pct >= 99.95) return '>99.9';
  return pct.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export const kwhText = (v: number | null, dp = 0): string =>
  v === null
    ? '—'
    : v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });

/** What the Energy cost tile shows. */
export type CostTile =
  /** `partial`: the cost service's sentence when the cost is built on partial data (answer 200). */
  | { state: 'value'; total: number; note: string; partial?: string; money?: string[] }
  /** An incomer is missing for the whole period: no cost, and the API's sentence says why. */
  | { state: 'noIncomer'; note: string }
  | { state: 'unset' }
  /** Cost is not defined for this selection (only unassigned meters, which carry no tariff). */
  | { state: 'na' }
  | { state: 'loading' }
  /** The cost service did not answer: unknown, never "no tariff". */
  | { state: 'error' };

const sumOrNull = (xs: (number | null)[]): number | null => {
  const some = xs.filter((x): x is number => x !== null);
  return some.length ? some.reduce((a, b) => a + b, 0) : null;
};

/** Source columns that fit one A4 landscape page width with wrapped headings. */
export const SOURCE_COLUMNS = 10;

/** Splits a table with one column per source into tables of at most `per` source columns (first column repeated). */
export function splitColumns(
  headers: string[],
  rows: Cell[][],
  per: number | undefined,
): { headers: string[]; rows: Cell[][] }[] {
  if (!per || headers.length - 1 <= per) return [{ headers, rows }];
  const parts: { headers: string[]; rows: Cell[][] }[] = [];
  for (let from = 1; from < headers.length; from += per) {
    const pick = <T>(r: T[]) => [r[0]!, ...r.slice(from, from + per)];
    parts.push({ headers: pick(headers), rows: rows.map(pick) });
  }
  return parts;
}

/**
 * Display model of a saved or generated Energy Usage document. Totals are the energy service's own numbers
 * (`sources[].total`, one per selected source; an ancestor wins so sources never overlap); the per-period
 * column only adds the sources' bucket values. Retired meters never reach the document (the resolver drops them).
 * A saved run whose sources may overlap passes `noTotal`: then nothing adds the sources (see `savedTotalBlock`).
 */
export function energyView(
  doc: EnergyUsageReportDoc,
  cost: CostTile,
  factorKgPerKwh: number | null | undefined,
  /** True when the ticked sources overlapped; they were pruned (ancestor wins), so the total is right and a note says so. */
  overlap = false,
  /** Why the sources must not be added (a saved run); each source then stands alone and there is no grand total. */
  noTotal?: string,
): ReportView {
  const grain = doc.rollup;
  const from = Date.parse(doc.period.from);
  const to = Date.parse(doc.period.to);
  const multiDay = grain === 'hour' && to - from > 86_400_000;
  const multiYear = grain === 'month' && sitePartsOf(from).y !== sitePartsOf(to - 1).y;
  let bins = doc.buckets.map((b) => ({
    label: bucketText(Date.parse(b.ts), grain, { multiDay, multiYear }),
    v: sumOrNull(b.values),
  }));
  while (bins.length > 0 && bins[bins.length - 1]!.v === null) bins = bins.slice(0, -1);

  const total = sumOrNull(doc.sources.map((s) => s.total));
  const peak = bins.reduce<{ label: string; v: number } | null>(
    (m, x) => (x.v !== null && (m === null || x.v > m.v) ? { label: x.label, v: x.v } : m),
    null,
  );
  const unitWord = grain;
  const unalloc = doc.sources.reduce((a, s) => a + (s.unallocated ?? 0), 0);
  // The average is the one calculation of `energyAverage.ts`; a document saved before it keeps its old figure (dash note).
  const avg = savedAverageFigure(doc.average, total, {
    label: `Average per ${unitWord}`,
    value: total !== null && bins.length ? total / bins.length : total === null ? null : 0,
  });
  const factor = factorKgPerKwh ?? doc.emissionFactorKgPerKwh ?? null;
  const kpis: ReportKpi[] = [
    {
      l: 'Total energy',
      v: kwhText(total),
      u: 'kWh',
      ...(unalloc > 0 ? { n: unallocatedNote(unalloc, 'kWh') } : {}),
    },
    { l: avg.label, v: kwhText(avg.value), u: 'kWh', n: avg.note },
    {
      l: `Highest ${unitWord}`,
      v: peak ? kwhText(peak.v) : '-',
      u: 'kWh',
      n: peak?.label ?? '',
    },
    cost.state === 'value'
      ? {
          l: 'Energy cost',
          v: kwhText(cost.total),
          u: 'PKR',
          n: [cost.note, cost.partial || cost.money ? 'partial' : ''].filter(Boolean).join(', '),
        }
      : {
          l: 'Energy cost',
          v: cost.state === 'loading' ? '…' : '—',
          u: 'PKR',
          n:
            cost.state === 'noIncomer'
              ? cost.note
              : cost.state === 'unset'
                ? 'Set tariff in Setup'
                : cost.state === 'na'
                  ? 'Not available for unassigned meters'
                  : cost.state === 'error'
                    ? 'Cost could not be loaded'
                    : '',
        },
    {
      l: 'Carbon',
      v: factor && total !== null ? kwhText((total * factor) / 1000, 1) : '—',
      u: 'tCO2e',
      n: factor ? '' : 'No emission factor set',
    },
  ];

  const view: ReportView = {
    kpis,
    chart: {
      kind: 'bar',
      categories: bins.map((b) => b.label),
      series: [{ name: 'Energy', data: bins.map((b) => b.v) }],
      yName: 'kWh',
      unit: 'kWh',
      legend: false,
    },
    headers: ['Period', 'Energy (kWh)', 'Share of total (%)'],
    rows: bins.map((b) => [
      b.label,
      // A period with no data is a dash, never 0.
      b.v === null ? null : Math.round(b.v),
      sharePct(b.v, total),
    ]),
    shareCol: 2,
    totalRow: ['Total', total === null ? null : Math.round(total), sharePct(total, total)],
    notes: withCostNote(
      cost,
      overlap
        ? [
            ...doc.notes,
            'Some selected meters are already included in a parent total and were counted once.',
          ]
        : doc.notes,
    ),
  };
  if (noTotal) {
    const last = doc.buckets.reduce((m, b, i) => (b.values.some((v) => v !== null) ? i : m), -1);
    const rows = doc.buckets.slice(0, last + 1).map((b) => ({
      label: bucketText(Date.parse(b.ts), grain, { multiDay, multiYear }),
      values: b.values,
    }));
    const dash = (l: string, u: string, n = ''): ReportKpi => ({ l, v: '—', u, n });
    view.kpis = [
      dash('Total energy', 'kWh', noTotal),
      dash(avg.label, 'kWh'),
      dash(`Highest ${unitWord}`, 'kWh'),
      kpis[3]!, // cost: the cost service counts a nested meter once
      dash('Carbon', 'tCO2e'),
    ];
    view.chart = {
      kind: 'bar',
      categories: rows.map((r) => r.label),
      series: doc.sources.map((s, k) => ({
        name: s.label,
        data: rows.map((r) => r.values[k] ?? null),
      })),
      yName: 'kWh',
      unit: 'kWh',
    };
    view.headers = ['Period', ...doc.sources.map((s) => `${s.label} (kWh)`)];
    view.rows = rows.map((r) => [
      r.label,
      ...doc.sources.map((_, k) => {
        const v = r.values[k] ?? null;
        return v === null ? null : Math.round(v);
      }),
    ]);
    delete view.shareCol;
    delete view.totalRow;
    view.columnsPerTable = SOURCE_COLUMNS;
    view.notes = [...view.notes, noTotal];
  }
  if (doc.sources.length > 1)
    view.sub = {
      title: 'By source',
      headers: ['Source', 'Energy (kWh)'],
      rows: doc.sources.map((s) => [s.label, s.total === null ? null : Math.round(s.total)]),
    };
  return view;
}

/** Rows of a view as CSV rows (the total row last). */
export const csvRows = (v: ReportView): Cell[][] => [
  ...v.rows,
  ...(v.totalRow ? [v.totalRow] : []),
];

/**
 * Display model of a server report (`POST /reports/preview`, templates 2 to 6): the server's `ReportModel`
 * as it is, so a saved run reopens exactly as it was generated. A missing value stays null (a dash).
 */
export function modelView(m: ReportModel): ReportView {
  const [first, ...rest] = m.subTables;
  return {
    kpis: m.kpis.map((k) => ({
      l: k.label,
      v: k.value,
      u: k.unit,
      ...(k.note ? { n: k.note } : {}),
    })),
    chart: m.chart,
    headers: m.table.headers,
    rows: m.table.rows,
    ...(m.table.totalRow ? { totalRow: m.table.totalRow } : {}),
    ...(m.table.shareCol !== undefined ? { shareCol: m.table.shareCol } : {}),
    ...(first ? { sub: first } : {}),
    ...(rest.length ? { moreSubs: rest } : {}),
    notes: m.notes,
  };
}

/** Document header of a server model (its meta text already says "(Pakistan Time)"). */
export function modelMeta(m: ReportModel, title: string, preview: boolean): ReportMeta {
  return {
    title,
    preview,
    siteName: m.meta.siteName,
    generatedText: `Generated ${dateTimeText(Date.parse(m.generatedAt))} (Pakistan Time)`,
    sourcesText: m.meta.sourcesText,
    periodText: m.meta.periodText,
    periodNote: m.meta.periodNote ?? null,
    rollupText: m.meta.rollupText,
  };
}

/** A cost built on partial data says so in the report's notes too. */
const withCostNote = (cost: CostTile, notes: string[]): string[] => {
  if (cost.state === 'noIncomer') return [...notes, cost.note];
  if (cost.state !== 'value') return notes;
  return [...notes, ...(cost.partial ? [cost.partial] : []), ...(cost.money ?? [])];
};
