import {
  REPORT_FLAG_GAP,
  REPORT_FLAG_PARTIAL,
  REPORT_FLAG_RESET,
  REPORT_SCHEMA_VERSION,
  averageBasis,
  estimatedEnergyLines,
  gapStatsOfMeters,
  type CalendarCut,
  type EnergyUsageReportDoc,
  type NodeEnergy,
  type ReportSource,
} from '@qtech-ems/contracts';
import {
  PRESETS as ENERGY_PRESETS,
  bucketLabelLong,
  buildEnergyModel,
  customRange,
  hourGrainAllowed,
  hoursOfMeter,
  presetRange,
  sitePartsOf,
  siteMidnight,
  startOfSiteDay,
  startOfSiteMonth,
  toSiteIso,
  type Range,
} from '@/features/energy/model';
import { toEnergy } from '@/shared/api/queries';
import type { EnergyGrain } from '@/shared/api/types';
import { RETIRED_NOT_COUNTED, RETIRED_PREFIX, type ResolvedSource } from '@/shared/hierarchy';

const DAY = 86_400_000;
export const REPORT_TAG = 'e_act_del';
export const REPORT_UNIT = 'kWh';

export type ReportPreset = 'today' | 'yesterday' | '7d' | 'month' | '30d' | 'last_month' | 'custom';

export const REPORT_PRESETS: { key: ReportPreset; label: string }[] = [
  ...ENERGY_PRESETS.filter((p) => p.key !== 'custom').map((p) => ({
    key: p.key as ReportPreset,
    label: p.label,
  })),
  { key: 'last_month', label: 'Last month' },
  { key: 'custom', label: 'Custom' },
];

export const presetLabel = (k: string) => REPORT_PRESETS.find((p) => p.key === k)?.label ?? k;

/** Site-time range of a preset (`to` exclusive). Custom takes inclusive site dates; null when invalid. */
export function reportRange(
  preset: ReportPreset,
  now: number,
  custom?: { from: string; to: string },
): Range | null {
  if (preset === 'custom') return custom ? customRange(custom.from, custom.to) : null;
  if (preset === 'last_month') {
    const start = startOfSiteMonth(now);
    const p = sitePartsOf(start - DAY);
    return { from: siteMidnight(p.y, p.m, 1), to: start };
  }
  return presetRange(preset, now);
}

/** The sensible rollup after picking a preset. */
export function defaultRollup(p: ReportPreset): EnergyGrain {
  return p === 'today' || p === 'yesterday' ? 'hour' : 'day';
}

export const rollupAllowed = (range: Range | null, g: EnergyGrain) =>
  g !== 'hour' || !range || hourGrainAllowed(range);

export interface BuildInput {
  data: NodeEnergy;
  /** Hour-grain energy of the selected meters (day and month reports); the data hours come from it. */
  hourly?: NodeEnergy['devices'];
  /** The site's production calendar: how the days and months of the average are cut. */
  cut: CalendarCut;
  sources: readonly ResolvedSource[];
  siteId: string | null;
  siteName: string;
  generatedBy: string;
  now: number;
  preset: ReportPreset;
  range: Range;
  rollup: EnergyGrain;
  includeQuality: boolean;
  /** Site emission factor (kgCO2e/kWh); null or absent = not set, so the report has no carbon column. */
  emissionFactorKgPerKwh?: number | null;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Turn one GET /energy/nodes response into a report. Nothing is calculated here that the energy
 * service has not already decided: a source's total IS the node's total from the service (the
 * Total meter as a reference, otherwise the sum of its measured children). Only the per-period
 * columns are assembled from the devices' own bucket series.
 */
export function buildEnergyUsageReport(i: BuildInput): EnergyUsageReportDoc {
  const { data, sources, range, rollup } = i;
  const deviceIds = [...new Set(sources.flatMap((s) => s.deviceIds))];
  const model = buildEnergyModel(
    toEnergy(data),
    deviceIds.map((id) => ({ id, name: id })),
    { range, grain: rollup, metric: REPORT_TAG, now: i.now, trim: false },
  );
  // Periods that have started; a future or empty bucket is not a row.
  const rows = model.rows.filter(
    (r) => r.ts <= i.now || deviceIds.some((d) => r.cells[d]!.value !== null),
  );

  const nodeById = new Map(data.nodes.map((n) => [n.nodeId, n]));
  const devById = new Map(data.devices.map((d) => [d.deviceId, d]));

  // The time with data the average divides by: the hour-grain energy of the selected meters, one calculation for
  // the screen, the files and the Energy page (energyAverage.ts).
  const hourSource = rollup === 'hour' ? data.devices : (i.hourly ?? []);
  const average = averageBasis({
    unit: rollup,
    meters: deviceIds.map((id) => hoursOfMeter(hourSource, id, REPORT_TAG)),
    from: range.from,
    to: range.to,
    now: i.now,
    cut: i.cut,
  });
  const buckets = rows.map((r) => {
    let flags = 0;
    const values = sources.map((s) => {
      let v: number | null = null;
      for (const d of s.deviceIds) {
        const c = r.cells[d];
        if (!c) continue;
        if (c.value !== null) v = (v ?? 0) + c.value;
        if (c.partial) flags |= REPORT_FLAG_PARTIAL;
        if (c.gap) flags |= REPORT_FLAG_GAP;
        if (c.reset) flags |= REPORT_FLAG_RESET;
      }
      return v === null ? null : round3(v);
    });
    return { ts: toSiteIso(r.ts), values, flags };
  });

  const reportSources: ReportSource[] = sources.map((s) => {
    const id = s.selectionId.startsWith(RETIRED_PREFIX)
      ? s.selectionId.slice(RETIRED_PREFIX.length)
      : s.selectionId;
    const node = nodeById.get(id);
    let total: number | null;
    let complete: boolean;
    if (s.retiredExcluded) {
      // Excluded from the selection: no kWh figure beside "not counted in totals".
      total = null;
      complete = false;
    } else if (node) {
      total = node.total;
      complete = node.complete;
    } else {
      const ds = s.deviceIds.map((d) => devById.get(d)).filter((d) => !!d);
      const present = ds.filter((d) => d!.total !== null);
      total = present.length ? present.reduce((a, d) => a + (d!.total as number), 0) : null;
      complete = ds.length > 0 && ds.every((d) => d!.complete);
    }
    let partial = 0;
    let gap = 0;
    let reset = 0;
    let missing = 0;
    const gapSt = gapStatsOfMeters(
      rows.map((r) =>
        s.deviceIds
          .map((d) => r.cells[d])
          .filter((c) => !!c)
          .map((c) => ({ gapMinutes: c!.gapMinutes, expectedMinutes: c!.expectedMinutes })),
      ),
    );
    // gaps over 7 days (in no bucket): the node's own amount, else the sum of its meters
    const unalloc = node
      ? (node.unallocated ?? 0)
      : s.deviceIds.reduce((a, d) => a + (devById.get(d)?.unallocated ?? 0), 0);
    for (const r of rows) {
      const cells = s.deviceIds.map((d) => r.cells[d]).filter((c) => !!c);
      if (cells.some((c) => c!.partial)) partial++;
      if (cells.some((c) => c!.gap)) gap++;
      if (cells.some((c) => c!.reset)) reset++;
      if (r.ts <= i.now && cells.length > 0 && cells.every((c) => c!.value === null)) missing++;
    }
    return {
      id: s.selectionId,
      label: s.label,
      mode: s.mode,
      meterCount: s.meterCount,
      total: total === null ? null : round3(total),
      complete,
      partialBuckets: partial,
      gapBuckets: gap,
      ...(gapSt.total > 0 ? { gapMinutes: gapSt.total, longestGapMinutes: gapSt.longest } : {}),
      ...(unalloc > 0 ? { unallocated: round3(unalloc) } : {}),
      resetBuckets: reset,
      missingBuckets: missing,
    };
  });

  const doc: EnergyUsageReportDoc = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    template: 'energy_usage',
    siteId: i.siteId,
    siteName: i.siteName,
    tz: 'Asia/Karachi',
    generatedAt: toSiteIso(i.now),
    generatedBy: i.generatedBy,
    period: {
      preset: i.preset,
      label: presetLabel(i.preset),
      from: toSiteIso(range.from),
      to: toSiteIso(range.to),
    },
    rollup,
    tagKey: REPORT_TAG,
    unit: data.unit === 'kWh' ? REPORT_UNIT : data.unit,
    includeQuality: i.includeQuality,
    ...(i.emissionFactorKgPerKwh ? { emissionFactorKgPerKwh: i.emissionFactorKgPerKwh } : {}),
    sources: reportSources,
    buckets,
    average,
    notes: [],
  };
  doc.notes = i.includeQuality ? qualityNotes(doc, sources, data) : [];
  return doc;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Plain-language data-quality notes, one line each. Empty when everything is complete. */
export function qualityNotes(
  doc: EnergyUsageReportDoc,
  sources: readonly ResolvedSource[],
  data: NodeEnergy,
): string[] {
  const unit = doc.rollup === 'hour' ? 'hour' : doc.rollup === 'day' ? 'day' : 'month';
  const out: string[] = [];
  doc.sources.forEach((s, k) => {
    if (s.mode === 'unknown')
      out.push(`${s.label}: no longer in the hierarchy, so it has no data.`);
    else if (s.mode === 'empty')
      out.push(
        sources[k]?.retiredExcluded
          ? `${s.label}: ${RETIRED_NOT_COUNTED}.`
          : `${s.label}: no meters below it, so it has no data.`,
      );
    else if (s.total === null) out.push(`${s.label}: no readings in this period.`);
    const bits: string[] = [];
    if (s.resetBuckets > 0)
      bits.push(
        `${plural(s.resetBuckets, unit)} with a counter reset (the reset is excluded, not counted as a spike)`,
      );
    const onlyPartial = Math.max(0, s.partialBuckets - s.gapBuckets - s.resetBuckets);
    if (onlyPartial > 0) bits.push(`${plural(onlyPartial, unit)} only partly reported`);
    if (s.missingBuckets > 0) bits.push(`${plural(s.missingBuckets, unit)} with no data`);
    if (bits.length) out.push(`${s.label}: ${bits.join('; ')}.`);
    for (const line of estimatedEnergyLines({ ...s, unit: doc.unit }))
      out.push(`${s.label}: ${line}`);
    if (sources[k] && sources[k]!.retiredDeviceIds.length > 0)
      out.push(`${s.label}: retired meter, showing its own history (not counted in any total).`);
  });
  if (overlaps(doc, sources))
    out.push(
      'Some sources overlap (for example an incomer and its feeders). Each total is correct on its own; do not add the totals together.',
    );
  for (const w of data.warnings) out.push(w);
  return out;
}

/** True when one selected source measures part of another (shared meters). */
function overlaps(doc: EnergyUsageReportDoc, sources: readonly ResolvedSource[]): boolean {
  void doc;
  const seen = new Set<string>();
  for (const s of sources) {
    for (const d of s.deviceIds) {
      if (seen.has(d)) return true;
    }
    s.deviceIds.forEach((d) => seen.add(d));
  }
  return false;
}

/* ---------- carbon ---------- */

export const CARBON_UNIT = 'kgCO₂e';

/** The emission factor when the report should show carbon: a factor was set and the report is active energy. */
export const carbonFactor = (doc: EnergyUsageReportDoc): number | null =>
  doc.emissionFactorKgPerKwh && doc.tagKey === REPORT_TAG && doc.unit === REPORT_UNIT
    ? doc.emissionFactorKgPerKwh
    : null;

/** kgCO2e = the energy service's total x the factor; null stays null, never 0. */
export const carbonOf = (kwh: number | null, factor: number): number | null =>
  kwh === null ? null : kwh * factor;

/* ---------- display helpers ---------- */

export function bucketLabelOf(ts: string, rollup: EnergyGrain): string {
  return bucketLabelLong(Date.parse(ts), rollup);
}

export function periodText(doc: EnergyUsageReportDoc): string {
  const from = Date.parse(doc.period.from);
  const last = Date.parse(doc.period.to) - 1;
  const d = (ms: number) => bucketLabelLong(startOfSiteDay(ms), 'day');
  return startOfSiteDay(from) === startOfSiteDay(last) ? d(from) : `${d(from)} to ${d(last)}`;
}

/** "Thu 3 Dec 2026, 10:05" in site time. */
export function stamp(iso: string): string {
  const ms = Date.parse(iso);
  const t = new Date(ms + 5 * 3_600_000);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${bucketLabelLong(startOfSiteDay(ms), 'day')}, ${two(t.getUTCHours())}:${two(t.getUTCMinutes())}`;
}

/* ---------- CSV ---------- */

const csvCell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/**
 * CSV of the report: a short header block, the per-period table (missing values are empty cells,
 * never 0) and the totals row from the energy service.
 */
export function reportCsv(doc: EnergyUsageReportDoc): string {
  const L: string[] = [];
  const meta = (k: string, v: string) => L.push([k, v].map(csvCell).join(','));
  meta('Report', 'Energy usage');
  meta('Site', doc.siteName);
  meta('Period', `${doc.period.from} to ${doc.period.to} (end exclusive)`);
  meta('Time zone', doc.tz);
  meta('Rollup', doc.rollup);
  meta('Unit', doc.unit);
  const factor = carbonFactor(doc);
  if (factor) meta('Emission factor (kgCO2e per kWh)', String(factor));
  meta('Generated at', doc.generatedAt);
  meta('Generated by', doc.generatedBy);
  L.push('');
  L.push(
    ['period_start', ...doc.sources.map((s) => `${s.label} (${doc.unit})`), 'complete']
      .map(csvCell)
      .join(','),
  );
  const num = (v: number | null) => (v === null ? '' : v.toFixed(3));
  for (const b of doc.buckets)
    L.push([b.ts, ...b.values.map(num), b.flags === 0 ? 'true' : 'false'].map(csvCell).join(','));
  L.push(
    ['Total over the period', ...doc.sources.map((s) => num(s.total)), ''].map(csvCell).join(','),
  );
  if (factor)
    L.push(
      [
        'Carbon over the period (kgCO2e)',
        ...doc.sources.map((s) => num(carbonOf(s.total, factor))),
        '',
      ]
        .map(csvCell)
        .join(','),
    );
  if (doc.includeQuality && doc.notes.length) {
    L.push('');
    L.push('Data quality notes');
    doc.notes.forEach((n) => L.push(csvCell(n)));
  }
  return L.join('\r\n') + '\r\n';
}

export const reportFileName = (doc: EnergyUsageReportDoc) =>
  `energy-usage_${doc.period.from.slice(0, 10)}_${doc.period.to.slice(0, 10)}_${doc.rollup}.csv`;

/** Default name of a saved run. */
export const runName = (doc: EnergyUsageReportDoc) =>
  `Energy usage, ${doc.period.label} (${doc.rollup})`;
