/**
 * Report template 1, Energy Usage (B5.4t), and the pieces templates 2 and 3 share: the ports they call, source
 * resolution, the site-time period and bucket axis, and the text helpers. Everything here is the server twin of
 * the web report (`features/reports/energy-usage/model.ts` and `v2/view.ts`); the golden file
 * `packages/contracts/fixtures/report-energy-parity.json` is asserted by jest and by vitest, so the two cannot drift.
 *
 * Rules (the meter-selection rule): an empty selection is the site total; an ancestor wins over its descendants;
 * retired meters are never counted in a sum (a selection of exactly one retired meter shows its own history, as
 * the shared resolver does); missing data is null and shown as a dash, never 0.
 */
import {
  REPORT_FLAG_GAP,
  REPORT_FLAG_PARTIAL,
  REPORT_FLAG_RESET,
  REPORT_SCHEMA_VERSION,
  averagePerDay,
  bucketCapMinutes,
  coveredMinutesByBucket,
  dataMinutesPerBucket,
  siteParts,
  toSiteIso,
  type EnergyBucket,
  type EnergyUsageReportDoc,
  type NodeEnergy,
  type NodeEnergyDevice,
  type ReportModel,
  type ReportParams,
  type ReportRollup,
  type ReportSource,
} from '@qtech-ems/contracts';
import {
  ReportError,
  throwIfAborted,
  type ReportRequester,
  type ReportTemplate,
} from '../report.model';
import {
  OVERLAP_NOTE,
  RETIRED_NOT_COUNTED,
  UNASSIGNED_PREFIX,
  abortable,
  bucketLabel,
  clip,
  numText,
  rangeText,
  reportWindow,
  resolveScope,
  rollupLabel,
  round,
  scopeSourcesText,
  sharePct,
  type ReportDataPorts,
  type Scope,
  type ScopeSource,
} from './report-scope';

const DAY = 86_400_000;
const sumOrNull = (xs: (number | null)[]): number | null => {
  const some = xs.filter((x): x is number => x !== null);
  return some.length ? some.reduce((a, b) => a + b, 0) : null;
};

/** Bucket value in kWh or kvarh from the counter's own unit; null when unusable (never 0). */
const UNIT_DIVISOR: Record<string, number> = {
  Wh: 1000,
  kWh: 1,
  VARh: 1000,
  kVARh: 1,
  varh: 1000,
  kvarh: 1,
  VAh: 1000,
  kVAh: 1,
};
export function bucketValue(b: EnergyBucket, rawUnit: string | null): number | null {
  const div = rawUnit === null ? undefined : UNIT_DIVISOR[rawUnit];
  if (b.energy !== null && b.energy !== undefined && div !== undefined) {
    const n = Number(b.energy);
    if (Number.isFinite(n)) return n / div;
  }
  if (typeof b.energyKwh === 'number' && Number.isFinite(b.energyKwh)) return b.energyKwh;
  return null;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Energy Usage                                                                                                 */
/* ------------------------------------------------------------------------------------------------------------ */

export const ENERGY_TAG = 'e_act_del';

/** What the Energy cost tile shows (web `CostTile`, without the loading state). */
export type CostTile =
  | { state: 'value'; total: number; note: string }
  | { state: 'unset' }
  /** Not defined for this selection (only unassigned meters, which carry no tariff). */
  | { state: 'na' }
  /** Server only: the cost port failed, so the tile says so instead of "Set tariff". Never in the golden. */
  | { state: 'error' };

export interface EnergyUsageInput {
  site: { id: string | null; name: string };
  scope: Scope;
  data: NodeEnergy;
  /** Hour-grain energy of the selected meters (day and month reports); the data hours come from it. */
  hourly?: NodeEnergyDevice[];
  from: number;
  to: number;
  rollup: ReportRollup;
  /** The bucket starts of the window (`reportWindow`). */
  buckets: number[];
  preset: string;
  now: number;
  includeQuality: boolean;
  /** Site emission factor (kgCO2e per kWh); null = not set. */
  factor: number | null;
  cost: CostTile;
  generatedBy: string;
}

const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The saved-run document of the web report (`buildEnergyUsageReport`), built from the same inputs. */
export function buildEnergyDoc(i: EnergyUsageInput): EnergyUsageReportDoc {
  const { data, scope, rollup } = i;
  const sources = scope.sources;
  const deviceIds = [...new Set(sources.flatMap((s) => s.deviceIds))];

  type Cell = {
    value: number | null;
    partial: boolean;
    gap: boolean;
    reset: boolean;
    minutes: number;
    expectedMinutes: number;
  };
  const series = new Map<string, Map<number, { b: EnergyBucket; unit: string | null }>>();
  for (const d of data.devices) {
    if (d.tagKey !== ENERGY_TAG) continue;
    const m = series.get(d.deviceId) ?? new Map();
    for (const b of d.series) m.set(Date.parse(b.ts), { b, unit: d.unit });
    series.set(d.deviceId, m);
  }
  const rows = i.buckets
    .map((ts) => {
      const cells = new Map<string, Cell>();
      for (const id of deviceIds) {
        const hit = series.get(id)?.get(ts);
        cells.set(
          id,
          hit
            ? {
                value: bucketValue(hit.b, hit.unit),
                partial: !hit.b.complete,
                gap: hit.b.nGap > 0,
                reset: hit.b.nReset > 0,
                minutes: hit.b.minutes,
                expectedMinutes: hit.b.expectedMinutes,
              }
            : {
                value: null,
                partial: false,
                gap: false,
                reset: false,
                minutes: 0,
                expectedMinutes: 0,
              },
        );
      }
      return { ts, cells };
    })
    // Periods that have started; a future or empty bucket is not a row.
    .filter((r) => r.ts <= i.now || deviceIds.some((d) => r.cells.get(d)!.value !== null));

  const nodeById = new Map(data.nodes.map((n) => [n.nodeId, n]));
  const devById = new Map(data.devices.map((d) => [d.deviceId, d]));

  // Minutes with data per bucket. Gap time is NOT counted as data for now (countsGapMinutes is false, pending the owner; see energyAverage.ts).
  const hourSource = rollup === 'hour' ? data.devices : i.hourly;
  const rowStarts = rows.map((r) => r.ts);
  const dataMinutes = hourSource
    ? coveredMinutesByBucket(
        deviceIds.map((id) => {
          const m = new Map<number, { value: number | null; minutes: number }>();
          for (const d of hourSource)
            if (d.deviceId === id && d.tagKey === ENERGY_TAG)
              for (const b of d.series)
                m.set(Date.parse(b.ts), { value: bucketValue(b, d.unit), minutes: b.minutes });
          return m;
        }),
        rowStarts,
        i.from,
        i.to,
        i.now,
      )
    : dataMinutesPerBucket(
        deviceIds.map((d) => rows.map((r) => r.cells.get(d)!)),
        bucketCapMinutes(rowStarts, i.from, i.to, i.now),
      );
  const buckets = rows.map((r, k) => {
    let flags = 0;
    const values = sources.map((s) => {
      let v: number | null = null;
      for (const d of s.deviceIds) {
        const c = r.cells.get(d);
        if (!c) continue;
        if (c.value !== null) v = (v ?? 0) + c.value;
        if (c.partial) flags |= REPORT_FLAG_PARTIAL;
        if (c.gap) flags |= REPORT_FLAG_GAP;
        if (c.reset) flags |= REPORT_FLAG_RESET;
      }
      return v === null ? null : round(v, 3);
    });
    return { ts: toSiteIso(r.ts), values, flags, dataMinutes: dataMinutes[k]! };
  });

  const reportSources: ReportSource[] = sources.map((s) => {
    const node = nodeById.get(s.selectionId);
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
    for (const r of rows) {
      const cells = s.deviceIds.map((d) => r.cells.get(d)).filter((c) => !!c);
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
      total: total === null ? null : round(total, 3),
      complete,
      partialBuckets: partial,
      gapBuckets: gap,
      resetBuckets: reset,
      missingBuckets: missing,
    };
  });

  const doc: EnergyUsageReportDoc = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    template: 'energy_usage',
    siteId: i.site.id,
    siteName: i.site.name,
    tz: 'Asia/Karachi',
    generatedAt: toSiteIso(i.now),
    generatedBy: i.generatedBy,
    period: {
      preset: i.preset,
      label: i.preset,
      from: toSiteIso(i.from),
      to: toSiteIso(i.to),
    },
    rollup,
    tagKey: ENERGY_TAG,
    unit: data.unit,
    includeQuality: i.includeQuality,
    ...(i.factor ? { emissionFactorKgPerKwh: i.factor } : {}),
    sources: reportSources,
    buckets,
    notes: [],
  };
  doc.notes = i.includeQuality ? qualityNotes(doc, sources, data) : [];
  return doc;
}

/** Plain-language data-quality notes, one line each. Empty when everything is complete. */
function qualityNotes(
  doc: EnergyUsageReportDoc,
  sources: readonly ScopeSource[],
  data: NodeEnergy,
): string[] {
  const unit = doc.rollup;
  const out: string[] = [];
  doc.sources.forEach((s, k) => {
    if (s.mode === 'empty')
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
    if (s.gapBuckets > 0)
      bits.push(
        `${plural(s.gapBuckets, unit)} with a communication gap (energy during the gap is not estimated)`,
      );
    const onlyPartial = Math.max(0, s.partialBuckets - s.gapBuckets - s.resetBuckets);
    if (onlyPartial > 0) bits.push(`${plural(onlyPartial, unit)} only partly reported`);
    if (s.missingBuckets > 0) bits.push(`${plural(s.missingBuckets, unit)} with no data`);
    if (bits.length) out.push(`${s.label}: ${bits.join('; ')}.`);
    if (sources[k] && sources[k]!.retiredDeviceIds.length > 0)
      out.push(`${s.label}: retired meter, showing its own history (not counted in any total).`);
  });
  const seen = new Set<string>();
  let shared = false;
  for (const s of sources) {
    for (const d of s.deviceIds) if (seen.has(d)) shared = true;
    s.deviceIds.forEach((d) => seen.add(d));
  }
  if (shared)
    out.push(
      'Some sources overlap (for example an incomer and its feeders). Each total is correct on its own; do not add the totals together.',
    );
  for (const w of data.warnings) out.push(w);
  return out;
}

/** The display model of the Energy Usage document (web `energyView`, as a `ReportModel`). */
export function energyModelOf(
  doc: EnergyUsageReportDoc,
  i: Pick<EnergyUsageInput, 'cost' | 'factor' | 'now'> & {
    scope: Scope;
    notice: string | null;
  },
): ReportModel {
  const grain = doc.rollup;
  const from = Date.parse(doc.period.from);
  const to = Date.parse(doc.period.to);
  const multiDay = grain === 'hour' && to - from > DAY;
  const multiYear = grain === 'month' && siteParts(from).y !== siteParts(to - 1).y;
  let bins = doc.buckets.map((b) => ({
    label: bucketLabel(Date.parse(b.ts), grain, { multiDay, multiYear }),
    v: sumOrNull(b.values),
  }));
  while (bins.length > 0 && bins[bins.length - 1]!.v === null) bins = bins.slice(0, -1);

  const total = sumOrNull(doc.sources.map((s) => s.total));
  const peak = bins.reduce<{ label: string; v: number } | null>(
    (m, x) => (x.v !== null && (m === null || x.v > m.v) ? { label: x.label, v: x.v } : m),
    null,
  );
  const avg = averagePerDay(doc, total);
  const factor = i.factor ?? doc.emissionFactorKgPerKwh ?? null;
  const cost = i.cost;
  const kpis: ReportModel['kpis'] = [
    { label: 'Total energy', value: numText(total), unit: 'kWh' },
    grain === 'day'
      ? { label: 'Average per day', value: numText(avg.value), unit: 'kWh', note: avg.text }
      : {
          // Hour and month reports keep their former average until the owner decides (B-1 pending question).
          label: `Average per ${grain}`,
          value: numText(
            total !== null && bins.length ? total / bins.length : total === null ? null : 0,
          ),
          unit: 'kWh',
        },
    {
      label: `Highest ${grain}`,
      value: peak ? numText(peak.v) : '\u2014',
      unit: 'kWh',
      note: peak?.label ?? '',
    },
    cost.state === 'value'
      ? { label: 'Energy cost', value: numText(cost.total), unit: 'PKR', note: cost.note }
      : {
          label: 'Energy cost',
          value: '—',
          unit: 'PKR',
          note:
            cost.state === 'unset'
              ? 'Set tariff in Setup'
              : cost.state === 'error'
                ? 'Cost not available right now'
                : 'Not available for unassigned meters',
        },
    {
      label: 'Carbon',
      value: factor && total !== null ? numText((total * factor) / 1000, 1) : '—',
      unit: 'tCO2e',
      note: factor ? '' : 'No emission factor set',
    },
  ];

  const notes = [
    ...(i.notice ? [i.notice] : []),
    ...doc.notes,
    ...(i.scope.overlap ? [OVERLAP_NOTE] : []),
  ];
  const table: ReportModel['table'] = {
    headers: ['Period', 'Energy (kWh)', 'Share of total (%)'],
    rows: bins.map((b) => [
      b.label,
      // A period with no data is a dash, never 0.
      b.v === null ? null : Math.round(b.v),
      sharePct(b.v, total),
    ]),
    shareCol: 2,
    totalRow: ['Total', total === null ? null : Math.round(total), sharePct(total, total)],
  };
  return {
    title: 'Energy Usage',
    subtitle: `${rollupLabel(grain)} energy, ${rangeText(from, to)}`,
    generatedAt: doc.generatedAt,
    generatedBy: doc.generatedBy,
    meta: {
      siteName: clip(doc.siteName),
      sourcesText: scopeSourcesText(i.scope),
      periodText: `${rangeText(from, to)} (Pakistan Time)`,
      rollupText: rollupLabel(grain),
    },
    kpis,
    chart: {
      kind: 'bar',
      categories: bins.map((b) => b.label),
      series: [{ name: 'Energy', data: bins.map((b) => b.v) }],
      yName: 'kWh',
      unit: 'kWh',
      legend: false,
    },
    table,
    subTables:
      doc.sources.length > 1
        ? [
            {
              title: 'By source',
              headers: ['Source', 'Energy (kWh)'],
              rows: doc.sources.map((s) => [
                clip(s.label),
                s.total === null ? null : Math.round(s.total),
              ]),
            },
          ]
        : [],
    notes: notes.map((n) => clip(n, 500)),
  };
}

/** Cost query of a selection, as the web `costQuery`: empty = site total; only unassigned meters = not available. */
export function costNodeIds(scope: Scope): string[] | 'na' {
  if (scope.requested.length === 0) return [];
  if (scope.requested.every((s) => s.startsWith(UNASSIGNED_PREFIX))) return 'na';
  return scope.selection.filter((s) => !s.startsWith(UNASSIGNED_PREFIX));
}

async function costTile(
  ports: ReportDataPorts,
  scope: Scope,
  from: number,
  to: number,
  signal: AbortSignal,
): Promise<CostTile> {
  const nodeIds = costNodeIds(scope);
  if (nodeIds === 'na') return { state: 'na' };
  try {
    const c = await abortable(signal, () =>
      ports.cost({ nodeIds, from: new Date(from), to: new Date(to) }, signal),
    );
    if (c.configured && c.totals.total !== null)
      return { state: 'value', total: c.totals.total, note: '' };
    return { state: 'unset' };
  } catch (e) {
    // A run that was stopped stays stopped; a cost that cannot be read says so.
    throwIfAborted(signal);
    if (e instanceof ReportError) throw e;
    return { state: 'error' };
  }
}

/** The energy service allows 62 days at hour grain: longer periods are read in windows of 60 days. */
const HOURLY_WINDOW_MS = 60 * DAY;

/**
 * The selected meters' hour-grain energy over the period (the report's data hours, `energyAverage.ts`), one
 * meter at a time and in windows of 60 days. A meter without a kWh counter has no series.
 */
async function hourlyEnergy(
  ports: ReportDataPorts,
  siteId: string,
  deviceIds: string[],
  from: number,
  to: number,
  signal: AbortSignal,
): Promise<NodeEnergyDevice[]> {
  const out: NodeEnergyDevice[] = [];
  for (const deviceId of deviceIds) {
    const series: NodeEnergyDevice['series'] = [];
    let first: NodeEnergyDevice | null = null;
    for (let a = from; a < to; a += HOURLY_WINDOW_MS) {
      const r = await abortable(signal, () =>
        ports.deviceEnergy(
          {
            siteId,
            deviceId,
            from: new Date(a),
            to: new Date(Math.min(to, a + HOURLY_WINDOW_MS)),
            grain: 'hour',
          },
          signal,
        ),
      );
      if (!r.device) continue;
      first ??= r.device;
      series.push(...r.device.series);
    }
    if (first) out.push({ ...first, series });
  }
  return out;
}

export function energyUsageTemplate(): ReportTemplate<ReportDataPorts> {
  return {
    id: 'energy_usage',
    label: 'Energy Usage',
    description: 'Energy used by the chosen meters over a period.',
    async build(
      ports: ReportDataPorts,
      params: ReportParams,
      signal: AbortSignal,
      requester?: ReportRequester,
    ): Promise<ReportModel> {
      const now = ports.now();
      const win = reportWindow(params, now);
      const site = await abortable(signal, () => ports.hierarchy(params.siteId, signal));
      const settings = await abortable(signal, () => ports.siteSettings(site.siteId, signal));
      const scope = resolveScope(site, params.sources);
      const [data, cost] = await Promise.all([
        abortable(signal, () =>
          ports.nodeEnergy(
            {
              siteId: site.siteId,
              tagKey: ENERGY_TAG,
              from: new Date(win.from),
              to: new Date(win.to),
              grain: win.grain,
            },
            signal,
          ),
        ),
        costTile(ports, scope, win.from, win.to, signal),
      ]);
      throwIfAborted(signal);
      const hourly =
        win.grain !== 'day'
          ? undefined
          : await hourlyEnergy(
              ports,
              site.siteId,
              [...new Set(scope.sources.flatMap((s) => s.deviceIds))],
              win.from,
              win.to,
              signal,
            );
      const input: EnergyUsageInput = {
        site: { id: site.siteId, name: site.siteName },
        scope,
        data,
        ...(hourly ? { hourly } : {}),
        from: win.from,
        to: win.to,
        rollup: win.grain,
        buckets: win.buckets,
        preset: params.period,
        now,
        includeQuality: params.includeQuality,
        factor: settings.emissionFactorKgPerKwh,
        cost,
        generatedBy: requester?.name ?? 'Unknown',
      };
      return energyModelOf(buildEnergyDoc(input), { ...input, notice: win.notice });
    },
  };
}
