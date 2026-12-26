/**
 * Report template 3, Power Factor (B5.4t). Per period, PF = kWh / sqrt(kWh^2 + kvarh^2) from the active and the
 * reactive energy the energy service reports for the same meters. The average is the aggregate PF of the period
 * (total kWh against total kvarh), never the plain mean of the periods. No cost.
 */
import type { EnergyBucket, NodeEnergy, ReportModel, ReportParams } from '@qtech-ems/contracts';
import {
  isFromFeedersNote,
  LIMIT_DEFAULTS,
  resolveLimit,
  siteParts,
  toSiteIso,
  unallocatedExcludedNote,
} from '@qtech-ems/contracts';
import {
  ReportError,
  throwIfAborted,
  type ReportRequester,
  type ReportTemplate,
} from '../report.model';
import {
  abortable,
  feederNotes,
  bucketLabel,
  clip,
  numText,
  rangeText,
  energyReadGrain,
  reportWindowFor,
  shapeEnergy,
  resolveScope,
  rollupLabel,
  round,
  scopeNotes,
  scopeSourcesText,
  trimTrailingEmpty,
  type ReportDataPorts,
  heldNotesFor,
} from './report-scope';
import { noReactive, placedSite, replacedNotes, spareNotes } from './report-places';
import { ENERGY_TAG, bucketValue } from './energy-usage';

export const REACTIVE_TAG = 'e_react_del';
export const PF_MIN_THRESHOLD = 0.5;
export const PF_MAX_THRESHOLD = 1;

/** `options.threshold`: absent = `fallback` (the site's PF minimum, else 0.90), otherwise a number from 0.5 to 1. */
export function pfThreshold(
  options: ReportParams['options'],
  fallback: number = LIMIT_DEFAULTS.pfAlarmMin,
): number {
  const raw = options.threshold;
  if (raw === undefined || raw === null) return fallback;
  if (
    typeof raw !== 'number' ||
    !Number.isFinite(raw) ||
    raw < PF_MIN_THRESHOLD ||
    raw > PF_MAX_THRESHOLD
  )
    throw new ReportError('The power factor threshold must be a number from 0.5 to 1.');
  return raw;
}

/** PF of one period; null when either energy is missing or the apparent energy is zero (never 0 for no data). */
export function powerFactor(kwh: number | null, kvarh: number | null): number | null {
  if (kwh === null || kvarh === null) return null;
  const apparent = Math.hypot(kwh, kvarh);
  return apparent > 0 ? kwh / apparent : null;
}

/**
 * The aggregate PF of the period, as utilities bill it: sum(kWh) / sqrt(sum(kWh)^2 + sum(kvarh)^2) over the
 * periods that have both energies. It is not the plain mean of the periods' PF.
 */
export function aggregatePowerFactor(
  periods: readonly { kwh: number | null; kvarh: number | null }[],
): number | null {
  let kwh = 0;
  let kvarh = 0;
  let any = false;
  for (const p of periods) {
    if (p.kwh === null || p.kvarh === null) continue;
    kwh += p.kwh;
    kvarh += p.kvarh;
    any = true;
  }
  return any ? powerFactor(kwh, kvarh) : null;
}

type Series = Map<string, Map<number, { b: EnergyBucket; unit: string | null }>>;
function seriesOf(data: NodeEnergy, tag: string): Series {
  const out: Series = new Map();
  for (const d of data.devices) {
    if (d.tagKey !== tag) continue;
    const m = out.get(d.deviceId) ?? new Map();
    for (const b of d.series) m.set(Date.parse(b.ts), { b, unit: d.unit });
    out.set(d.deviceId, m);
  }
  return out;
}

export function powerFactorTemplate(): ReportTemplate<ReportDataPorts> {
  return {
    id: 'power_factor',
    label: 'Power Factor',
    description: 'Power factor and the time it spends under a threshold.',
    async build(
      ports: ReportDataPorts,
      params: ReportParams,
      signal: AbortSignal,
      requester?: ReportRequester,
    ): Promise<ReportModel> {
      pfThreshold(params.options); // a bad option is refused before any data is read
      const now = ports.now();
      const win = await reportWindowFor(ports, params, now, signal);
      const placed = await placedSite(
        ports,
        await abortable(signal, () => ports.hierarchy(params.siteId, signal)),
        win,
        signal,
      );
      const { site, links } = placed;
      const scope = resolveScope(site, params.sources);
      const settings = await abortable(signal, () => ports.siteSettings(site.siteId, signal));
      const threshold = pfThreshold(
        params.options,
        resolveLimit('pfAlarmMin', { pfAlarmMin: settings.pfAlarmMin ?? null }).value,
      );
      const query = (tagKey: string) =>
        abortable(signal, async () =>
          // a production window's days and months are added up from hours (F-1c)
          shapeEnergy(
            win,
            await ports.nodeEnergy(
              {
                siteId: site.siteId,
                tagKey,
                from: new Date(win.from),
                to: new Date(win.to),
                grain: energyReadGrain(win),
              },
              signal,
            ),
          ),
        );
      const [active, reactive] = await Promise.all([query(ENERGY_TAG), query(REACTIVE_TAG)]);
      throwIfAborted(signal);

      const kwhSeries = seriesOf(active, ENERGY_TAG);
      const kvarhSeries = seriesOf(reactive, REACTIVE_TAG);
      // a place where one meter has reactive energy and another has not: no power factor while that one was there
      const blind = await noReactive(
        ports,
        site,
        links,
        scope.deviceIds,
        REACTIVE_TAG,
        win,
        signal,
      );
      const grain = win.grain;
      const multiDay = grain === 'hour' && win.to - win.from > 86_400_000;
      const multiYear = grain === 'month' && siteParts(win.from).y !== siteParts(win.to - 1).y;
      let leftOut = false;
      let bins = win.buckets
        .filter((t) => t <= now)
        .map((ts, bi) => {
          const end = win.buckets[bi + 1] ?? win.to;
          // A meter counts only when it has both energies in the period, so PF is never mixed up.
          let kwh: number | null = null;
          let kvarh: number | null = null;
          for (const d of scope.deviceIds) {
            const a = kwhSeries.get(d)?.get(ts);
            const r = blind.covers(d, ts, end) ? undefined : kvarhSeries.get(d)?.get(ts);
            const ka = a ? bucketValue(a.b, a.unit) : null;
            const kr = r ? bucketValue(r.b, r.unit) : null;
            if (ka !== null && kr !== null) {
              kwh = (kwh ?? 0) + ka;
              kvarh = (kvarh ?? 0) + kr;
            } else if (ka !== null || kr !== null) leftOut = true;
          }
          return {
            ts,
            label: bucketLabel(ts, grain, { multiDay, multiYear }),
            kwh,
            kvarh,
            pf: powerFactor(kwh, kvarh),
          };
        });
      bins = trimTrailingEmpty(bins, (b) => b.kwh !== null);

      // gaps over 7 days sit in no period: named next to the figures, not part of the power factor
      const unalloc = active.devices
        .filter((d) => d.tagKey === ENERGY_TAG && scope.deviceIds.includes(d.deviceId))
        .reduce((a, d) => a + (d.unallocated ?? 0), 0);
      const withPf = bins.filter((b) => b.pf !== null);
      const avg = aggregatePowerFactor(bins);
      const lowest = withPf.reduce<(typeof bins)[number] | null>(
        (m, b) => (m === null || (b.pf as number) < (m.pf as number) ? b : m),
        null,
      );
      const below = withPf.filter((b) => (b.pf as number) < threshold).length;
      const thresholdText = threshold.toFixed(2);

      const notes = [
        ...(win.notice ? [win.notice] : []),
        ...(await heldNotesFor(ports, scope.deviceIds, [ENERGY_TAG, REACTIVE_TAG], win, signal)),
        ...win.longPeriodNotes,
        ...scopeNotes(scope),
        ...feederNotes(
          site,
          params.sources.length > 0 ? scope.sources.map((s) => s.selectionId) : [],
        ),
        ...replacedNotes(site, links, scope.deviceIds, win, now),
        ...spareNotes(placed, params.sources, win),
        ...blind.notes,
        ...(scope.deviceIds.length === 0 ? ['The selection has no active meter.'] : []),
        ...(leftOut
          ? [
              'Some meters had no reactive or no active energy reading in a period, so they are left out of the power factor there.',
            ]
          : []),
        ...(bins.length > 0 && withPf.length === 0
          ? ['No power factor can be worked out for this period.']
          : []),
        ...(unalloc > 0 ? [`${unallocatedExcludedNote(unalloc, 'kWh', 'the power factor')}.`] : []),
        // a note about the meters, not about one energy, is said once; "from feeders" is said for the selection only
        ...[...new Set([...active.warnings, ...reactive.warnings])].filter(
          (w) => !isFromFeedersNote(w),
        ),
      ];

      return {
        title: 'Power Factor',
        subtitle: `${rollupLabel(grain)} power factor, ${rangeText(win.from, win.to)}`,
        generatedAt: toSiteIso(now),
        generatedBy: requester?.name ?? 'Unknown',
        meta: {
          siteName: clip(site.siteName),
          sourcesText: scopeSourcesText(scope),
          periodText: `${rangeText(win.from, win.to)} (Pakistan Time)`,
          rollupText: rollupLabel(grain),
        },
        kpis: [
          {
            label: 'Average power factor',
            value: avg === null ? '—' : numText(round(avg, 3), 3),
            unit: '',
            note: 'Total energy against total reactive energy',
          },
          {
            label: 'Lowest period',
            value: lowest ? numText(round(lowest.pf as number, 3), 3) : '—',
            unit: '',
            note: lowest?.label ?? '',
          },
          {
            label: `Periods below ${thresholdText}`,
            value: withPf.length ? String(below) : '—',
            unit: 'periods',
            note: withPf.length ? `of ${withPf.length} with data` : '',
          },
        ],
        chart: {
          kind: 'line',
          categories: bins.map((b) => b.label),
          series: [
            {
              name: 'Power factor',
              data: bins.map((b) => (b.pf === null ? null : round(b.pf, 3))),
            },
          ],
          yName: 'Power factor',
          legend: false,
          limit: { value: threshold, label: `Threshold ${thresholdText}` },
        },
        table: {
          headers: ['Period', 'Energy (kWh)', 'Reactive (kvarh)', 'Power factor'],
          rows: bins.map((b) => [
            b.label,
            b.kwh === null ? null : round(b.kwh, 1),
            b.kvarh === null ? null : round(b.kvarh, 1),
            b.pf === null ? null : round(b.pf, 3),
          ]),
        },
        subTables: [],
        // with replaced meters the two energy reads carry the same lines: each said once
        notes: (links.length > 0 ? [...new Set(notes)] : notes).map((n) => clip(n, 500)),
      };
    },
  };
}
