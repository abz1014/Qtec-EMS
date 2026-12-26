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
  combineCoverage,
  coverageNote,
  savedAverageFigure,
  siteParts,
  toSiteIso,
  type AverageBasis,
  type EnergyBucket,
  type EnergyUsageReportDoc,
  type NodeEnergy,
  type ReportModel,
  type ReportParams,
  type ReportRollup,
  type ReportSource,
  counterToK,
  estimatedEnergyLines,
  unallocatedNote,
  gapStatsOfMeters,
  isFromFeedersNote,
  isNoMoneyNote,
  notesOfTotal,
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
  excludedNote,
  UNASSIGNED_PREFIX,
  abortable,
  bucketLabel,
  clip,
  numText,
  rangeText,
  energyReadGrain,
  reportWindowFor,
  resolveScope,
  feederNotes,
  shapeEnergy,
  rollupLabel,
  round,
  scopeSourcesText,
  sharePct,
  type ReportDataPorts,
  type Scope,
  type ScopeSource,
  heldNotesFor,
} from './report-scope';
import { placedSite, replacedNotes, spareNotes } from './report-places';

const DAY = 86_400_000;
const sumOrNull = (xs: (number | null)[]): number | null => {
  const some = xs.filter((x): x is number => x !== null);
  return some.length ? some.reduce((a, b) => a + b, 0) : null;
};

/** Bucket value in kWh, kvarh or kVAh from the counter's own unit; null when unusable (never 0). */
export function bucketValue(b: EnergyBucket, rawUnit: string | null): number | null {
  if (b.energy !== null && b.energy !== undefined) {
    const n = Number(b.energy);
    const k = Number.isFinite(n) ? counterToK(rawUnit, n) : null;
    if (k !== null) return k;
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
  | { state: 'value'; total: number; note: string; partial?: string; money?: string[] }
  /** An incomer is missing for the whole period: no cost, and the API's sentence says why. */
  | { state: 'noIncomer'; note: string }
  | { state: 'unset' }
  /** Every selected meter was retired before the period: nothing is counted, so no cost is expected. */
  | { state: 'notCounted' }
  // a replaced meter picked alone: it has no node any more, so no cost can be worked out
  | { state: 'gone' }
  /** Not defined for this selection (only unassigned meters, which carry no tariff). */
  | { state: 'na' }
  /** Server only: the cost port failed, so the tile says so instead of "Set tariff". Never in the golden. */
  | { state: 'error' };

export interface EnergyUsageInput {
  site: { id: string | null; name: string };
  scope: Scope;
  /** "from feeders, incomer missing" notes of the selection. */
  screenNotes?: string[];
  data: NodeEnergy;
  /** The time with data the average divides by (`ports.energyAverage`, one calculation in `energyAverage.ts`). */
  average: AverageBasis;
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
    /** Estimated (gap) minutes of the bucket and the minutes it is expected to cover (see `gapStats`). */
    gapMin: number;
    expMin: number;
    /** After the meter's retirement date: not part of this meter's scope, so never "no data". */
    out: boolean;
  };
  const series = new Map<string, Map<number, { b: EnergyBucket; unit: string | null }>>();
  const cutAt = new Map<string, number>();
  for (const d of data.devices) {
    if (d.tagKey !== ENERGY_TAG) continue;
    const m = series.get(d.deviceId) ?? new Map();
    for (const b of d.series) m.set(Date.parse(b.ts), { b, unit: d.unit });
    series.set(d.deviceId, m);
    if (d.countedUntil) cutAt.set(d.deviceId, Date.parse(d.countedUntil));
  }
  const rows = i.buckets
    .map((ts) => {
      const cells = new Map<string, Cell>();
      for (const id of deviceIds) {
        const hit = series.get(id)?.get(ts);
        const until = cutAt.get(id);
        if (!hit && until !== undefined && ts >= until) {
          // after the retirement date: out of this meter's scope (not "no data")
          cells.set(id, {
            value: null,
            partial: false,
            gap: false,
            reset: false,
            gapMin: 0,
            expMin: 0,
            out: true,
          });
          continue;
        }
        cells.set(
          id,
          hit
            ? {
                value: bucketValue(hit.b, hit.unit),
                partial: !hit.b.complete,
                gap: hit.b.nGap > 0,
                reset: hit.b.nReset > 0,
                gapMin: hit.b.nGap,
                expMin: hit.b.expectedMinutes,
                out: false,
              }
            : {
                value: null,
                partial: false,
                gap: false,
                reset: false,
                gapMin: 0,
                expMin: 0,
                out: false,
              },
        );
      }
      return { ts, cells };
    })
    // Periods that have started; a future or empty bucket is not a row.
    .filter((r) => r.ts <= i.now || deviceIds.some((d) => r.cells.get(d)!.value !== null));

  const nodeById = new Map(data.nodes.map((n) => [n.nodeId, n]));
  const devById = new Map(data.devices.map((d) => [d.deviceId, d]));

  const average = i.average;
  const buckets = rows.map((r) => {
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
    return { ts: toSiteIso(r.ts), values, flags };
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
    // gaps over 7 days (in no bucket): the node's own amount, else the sum of its meters
    const unalloc = node
      ? (node.unallocated ?? 0)
      : s.deviceIds.reduce((a, d) => a + (devById.get(d)?.unallocated ?? 0), 0);
    let partial = 0;
    let gap = 0;
    let reset = 0;
    let missing = 0;
    const gapSt = gapStatsOfMeters(
      rows.map((r) =>
        s.deviceIds
          .map((d) => r.cells.get(d))
          .filter((c) => !!c)
          .map((c) => ({ gapMinutes: c!.gapMin, expectedMinutes: c!.expMin })),
      ),
    );
    for (const r of rows) {
      const cells = s.deviceIds.map((d) => r.cells.get(d)).filter((c) => !!c);
      if (cells.some((c) => c!.partial)) partial++;
      if (cells.some((c) => c!.gap)) gap++;
      if (cells.some((c) => c!.reset)) reset++;
      const inScope = cells.filter((c) => !c!.out);
      if (r.ts <= i.now && inScope.length > 0 && inScope.every((c) => c!.value === null)) missing++;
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
      ...(gapSt.total > 0 ? { gapMinutes: gapSt.total, longestGapMinutes: gapSt.longest } : {}),
      ...(unalloc > 0 ? { unallocated: round(unalloc, 3) } : {}),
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
    average,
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
          ? excludedNote(sources[k]!)
          : `${s.label}: no meters below it, so it has no data.`,
      );
    else if (s.total === null && !sources[k]?.retiredBeforeWindow)
      out.push(`${s.label}: no readings in this period.`);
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
      out.push(
        sources[k]!.retiredBeforeWindow
          ? `${s.label}: ${RETIRED_NOT_COUNTED}.`
          : `${s.label}: retired meter, showing its own history (not counted in any total).`,
      );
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
  // the totals add up several meters: say which have no data or too little of the period (OD-11)
  const note = coverageNote(
    combineCoverage(
      sources.map((s) => data.nodes.find((n) => n.nodeId === s.selectionId)?.coverage),
    ),
  );
  if (note) out.push(`The totals are partial: ${note}.`);
  // the "from feeders" notes of the report are those of its own selection (`screenNotes`), not of the whole site
  for (const w of data.warnings) if (!isFromFeedersNote(w)) out.push(w);
  return out;
}

/** The display model of the Energy Usage document (web `energyView`, as a `ReportModel`). */
export function energyModelOf(
  doc: EnergyUsageReportDoc,
  i: Pick<EnergyUsageInput, 'cost' | 'factor' | 'now'> & {
    scope: Scope;
    screenNotes?: readonly string[];
    notice: string | null;
    longPeriodNotes?: readonly string[];
    /** Held readings (C-1), shown whether or not the quality notes are on. */
    heldNotes?: readonly string[];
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
  const unalloc = doc.sources.reduce((a, s) => a + (s.unallocated ?? 0), 0);
  const peak = bins.reduce<{ label: string; v: number } | null>(
    (m, x) => (x.v !== null && (m === null || x.v > m.v) ? { label: x.label, v: x.v } : m),
    null,
  );
  // The average is the one calculation of `energyAverage.ts`; a document saved before it keeps its old figure (dash note).
  const avg = savedAverageFigure(doc.average, total, {
    label: `Average per ${grain}`,
    value: total !== null && bins.length ? total / bins.length : total === null ? null : 0,
  });
  const factor = i.factor ?? doc.emissionFactorKgPerKwh ?? null;
  const cost = i.cost;
  const kpis: ReportModel['kpis'] = [
    {
      label: 'Total energy',
      value: numText(total),
      unit: 'kWh',
      ...(unalloc > 0 ? { note: unallocatedNote(unalloc, 'kWh') } : {}),
    },
    { label: avg.label, value: numText(avg.value), unit: 'kWh', note: avg.note },
    {
      label: `Highest ${grain}`,
      value: peak ? numText(peak.v) : '-',
      unit: 'kWh',
      note: peak?.label ?? '',
    },
    cost.state === 'value'
      ? {
          label: 'Energy cost',
          value: numText(cost.total),
          unit: 'PKR',
          note: [cost.note, cost.partial || cost.money?.length ? 'partial' : '']
            .filter(Boolean)
            .join(', '),
        }
      : {
          label: 'Energy cost',
          value: '—',
          unit: 'PKR',
          note:
            cost.state === 'gone'
              ? 'no cost: this meter is not in the plant tree any more'
              : cost.state === 'notCounted'
                ? RETIRED_NOT_COUNTED
                : cost.state === 'unset'
                  ? 'Set tariff in Setup'
                  : cost.state === 'noIncomer'
                    ? cost.note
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

  // "Retired meter: not counted" is shown whether or not the quality notes are on (as in Demand and Data Health)
  const retiredNotes = i.scope.sources
    .filter((s) => s.asPart || (s.retiredBeforeWindow && s.retiredDeviceIds.length > 0))
    .map((s) => (s.asPart ? excludedNote(s) : `${s.label}: ${RETIRED_NOT_COUNTED}.`))
    .filter((n) => !doc.notes.includes(n));
  const notes = [
    ...(i.notice ? [i.notice] : []),
    ...(i.heldNotes ?? []),
    ...(i.longPeriodNotes ?? []),
    ...retiredNotes,
    ...(i.screenNotes ?? []),
    ...doc.notes,
    ...(i.scope.overlap ? [OVERLAP_NOTE] : []),
    // a cost built on partial data says so (answer 200), as on screen
    ...(cost.state === 'value' && cost.partial ? [cost.partial] : []),
    // cost up to the date an incomer was lost, or none at all
    ...(cost.state === 'value' ? (cost.money ?? []) : []),
    ...(cost.state === 'noIncomer' ? [cost.note] : []),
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
    const money = c.warnings?.filter(isNoMoneyNote) ?? [];
    if (c.configured && c.totals.total !== null) {
      const partial = c.warnings
        ?.find((w) => w.startsWith('The total is partial:'))
        ?.replace('The total is', 'The energy cost is');
      return {
        state: 'value',
        total: c.totals.total,
        note: '',
        ...(partial ? { partial } : {}),
        ...(money.length ? { money } : {}),
      };
    }
    if (c.configured && money.length) return { state: 'noIncomer', note: money.join(' ') };
    // a tariff is set but the only meters were retired before the period: not "Set tariff"
    if (
      c.configured &&
      scope.sources.length > 0 &&
      scope.sources.every((s) => s.retiredBeforeWindow && s.retiredDeviceIds.length > 0)
    )
      return { state: 'notCounted' };
    return { state: 'unset' };
  } catch (e) {
    // A run that was stopped stays stopped; a cost that cannot be read says so.
    throwIfAborted(signal);
    if (e instanceof ReportError) throw e;
    return { state: 'error' };
  }
}

/**
 * The meters the average (and its size cap) is asked for: the sources' meters that have the energy series in this
 * report's data, sorted, once each. The screen builds the same list (`averageIds` in the web), so the figure and the
 * cap are the same on screen, in the PDF and in the Excel file.
 */
export function averageMeterIds(
  sources: readonly { deviceIds: readonly string[] }[],
  data: { devices: readonly { deviceId: string; tagKey: string }[] },
): string[] {
  const have = new Set(data.devices.filter((d) => d.tagKey === ENERGY_TAG).map((d) => d.deviceId));
  return [...new Set(sources.flatMap((s) => s.deviceIds))].filter((id) => have.has(id)).sort();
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
      const win = await reportWindowFor(ports, params, now, signal);
      const placed = await placedSite(
        ports,
        await abortable(signal, () => ports.hierarchy(params.siteId, signal)),
        win,
        signal,
      );
      const { site, links } = placed;
      const settings = await abortable(signal, () => ports.siteSettings(site.siteId, signal));
      const scope = resolveScope(site, params.sources);
      const [read, tile] = await Promise.all([
        abortable(signal, async () =>
          // a production window's days and months are added up from hours (F-1c)
          shapeEnergy(
            win,
            await ports.nodeEnergy(
              {
                siteId: site.siteId,
                tagKey: ENERGY_TAG,
                from: new Date(win.from),
                to: new Date(win.to),
                grain: energyReadGrain(win),
              },
              signal,
            ),
          ),
        ),
        costTile(ports, scope, win.from, win.to, signal),
      ]);
      // a meter the report's total does not use is not named (F-11)
      const data = {
        ...read,
        warnings: notesOfTotal(
          read.warnings,
          site.nodes,
          params.sources.length > 0 ? scope.sources.map((s) => s.selectionId) : [],
          new Set(site.devices.filter((d) => !d.enabled).map((d) => d.id)),
        ),
      };
      const replaced = new Set(links.map((l) => UNASSIGNED_PREFIX + l.oldDeviceId));
      const cost: CostTile =
        tile.state === 'na' && scope.requested.every((id) => replaced.has(id))
          ? { state: 'gone' }
          : tile;
      throwIfAborted(signal);
      const average = await abortable(signal, () =>
        ports.energyAverage(
          {
            siteId: site.siteId,
            deviceIds: averageMeterIds(scope.sources, data),
            from: win.from,
            to: win.to,
            unit: win.grain,
            now,
          },
          signal,
        ),
      );
      const input: EnergyUsageInput = {
        site: { id: site.siteId, name: site.siteName },
        screenNotes: feederNotes(
          site,
          params.sources.length > 0 ? scope.sources.map((s) => s.selectionId) : [],
        ),
        scope,
        data,
        average,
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
      return energyModelOf(buildEnergyDoc(input), {
        ...input,
        notice: win.notice,
        longPeriodNotes: win.longPeriodNotes,
        // shown like the held readings, whether or not the quality notes are on
        heldNotes: [
          ...(await heldNotesFor(ports, scope.deviceIds, [ENERGY_TAG], win, signal)),
          ...replacedNotes(site, links, scope.deviceIds, win, now),
          // the quality notes carry the energy read's own lines: not said twice
          ...spareNotes(placed, params.sources, win).filter(
            (n) => !(params.includeQuality && data.warnings.includes(n)),
          ),
        ],
      });
    },
  };
}
