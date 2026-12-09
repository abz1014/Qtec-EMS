/**
 * Report template 2, Demand / MDI (B5.4t). Peak demand per period with the time it happened, against the contract
 * MDI. The peak and its time come from `StatsService` (sample_1m up to two days, sample_1h beyond, the minute
 * refined from sample_1m), through the injected stats port. With several meters the peak is the sum of the meter
 * peaks (an upper bound of the coincident peak), the same as the cost service and the demand gadget, and the
 * header says so. The contract percentage appears only for the site total.
 */
import { NotFoundException } from '@nestjs/common';
import { siteParts, type ReportModel, type ReportParams } from '@qtech-ems/contracts';
import { COST_DEMAND_KEYS, toKw } from '../../cost/cost.service';
import { throwIfAborted, type ReportRequester, type ReportTemplate } from '../report.model';
import {
  bucketText,
  clip,
  dateTimeLabel,
  guarded,
  kwhText,
  mapLimit,
  nextReportBucket,
  rangeText,
  reportBuckets,
  reportWindow,
  resolveScope,
  scopeNotes,
  rollupLabel,
  round1,
  sourcesText,
  toSiteIso,
  trimTrailingEmpty,
  type ReportDataPorts,
  type PortStatEntry,
} from './energy-usage';

/** Share of the contract MDI above which a period counts in "Periods above 90 %". */
export const DEMAND_WARN_PCT = 90;
const STATS_CONCURRENCY = 4;

/** The first demand key with a maximum and a supported unit, with the time of that maximum. */
export function pickPeak(
  entries: readonly PortStatEntry[],
  keys: readonly string[] = COST_DEMAND_KEYS,
): { kw: number | null; at: string | null; badUnits: string[] } {
  const badUnits: string[] = [];
  for (const k of keys) {
    const e = entries.find((x) => x.key === k);
    if (!e || e.max === null) continue;
    const kw = toKw(e.max, e.unit);
    if (kw === null) {
      badUnits.push(`${k} in "${e.unit}"`);
      continue;
    }
    return { kw, at: e.maxAt, badUnits };
  }
  return { kw: null, at: null, badUnits };
}

interface PeakCell {
  kw: number | null;
  at: string | null;
}

export function demandMdiTemplate(): ReportTemplate<ReportDataPorts> {
  return {
    id: 'demand_mdi',
    label: 'Demand / MDI',
    description: 'Peak demand and maximum demand indicator.',
    async build(
      ports: ReportDataPorts,
      params: ReportParams,
      signal: AbortSignal,
      requester?: ReportRequester,
    ): Promise<ReportModel> {
      const now = ports.now();
      const win = reportWindow(params, now);
      const site = await guarded(signal, () => ports.resolveSite(params.siteId, signal));
      const [hierarchy, settings] = await Promise.all([
        guarded(signal, () => ports.hierarchy(site.siteId, signal)),
        guarded(signal, () => ports.siteSettings(site.siteId, signal)),
      ]);
      const scope = resolveScope(hierarchy, params.sources);
      const devices = scope.deviceIds;
      const multi = devices.length > 1;

      const starts = reportBuckets(win.from, win.to, win.rollup).filter((t) => t <= now);
      const tasks = starts.flatMap((ts) => devices.map((d) => ({ ts, d })));
      const badUnits = new Set<string>();
      const peaks = await mapLimit(tasks, STATS_CONCURRENCY, signal, async (t) => {
        const from = new Date(Math.max(t.ts, win.from));
        const to = new Date(Math.min(nextReportBucket(t.ts, win.rollup), win.to));
        try {
          const st = await guarded(signal, () =>
            ports.stats(t.d, [...COST_DEMAND_KEYS], from, to, signal),
          );
          const p = pickPeak(st.stats);
          for (const u of p.badUnits)
            badUnits.add(
              `Meter "${scope.deviceNames.get(t.d) ?? t.d}": demand ${u} is not W, kW or MW`,
            );
          return { kw: p.kw, at: p.at } satisfies PeakCell;
        } catch (e) {
          throwIfAborted(signal);
          if (e instanceof NotFoundException) return { kw: null, at: null } satisfies PeakCell;
          throw e;
        }
      });

      // One value per period: the meter's own peak, or the sum of the meter peaks that have data.
      const grain = win.rollup;
      const multiDay = grain === 'hour' && win.to - win.from > 86_400_000;
      const multiYear = grain === 'month' && siteParts(win.from).y !== siteParts(win.to - 1).y;
      let incompleteBuckets = 0;
      let bins = starts.map((ts, bi) => {
        const cells = devices.map((_, di) => peaks[bi * devices.length + di]!);
        const have = cells.filter((c) => c.kw !== null);
        if (have.length < cells.length && have.length > 0) incompleteBuckets++;
        const kw = have.length ? have.reduce((a, c) => a + (c.kw as number), 0) : null;
        const at = !multi && have.length === 1 ? have[0]!.at : null;
        return { ts, label: bucketText(ts, grain, { multiDay, multiYear }), kw, at };
      });
      bins = trimTrailingEmpty(bins, (b) => b.kw !== null);

      const mdi = scope.siteTotal ? settings.contractMdiKw : null;
      const pctOf = (kw: number | null): number | null =>
        kw === null || mdi === null ? null : round1((100 * kw) / mdi);

      const peak = bins.reduce<(typeof bins)[number] | null>(
        (m, b) => (b.kw !== null && (m === null || b.kw > (m.kw as number)) ? b : m),
        null,
      );
      const above = bins.filter(
        (b) => b.kw !== null && mdi !== null && (100 * b.kw) / mdi > DEMAND_WARN_PCT,
      );
      const mdiNote = !scope.siteTotal
        ? 'The contract MDI applies to the site total only'
        : 'Contract MDI not set';
      const vsContract = peak && mdi !== null ? pctOf(peak.kw) : null;

      const kpis: ReportModel['kpis'] = [
        {
          label: 'Peak demand',
          value: peak ? kwhText(peak.kw, 1) : '—',
          unit: 'kW',
          note: peak
            ? multi
              ? 'Sum of the meter peaks'
              : peak.at
                ? dateTimeLabel(Date.parse(peak.at))
                : ''
            : '',
        },
        mdi !== null
          ? { label: 'Contract MDI', value: kwhText(mdi, 0), unit: 'kW', note: '' }
          : { label: 'Contract MDI', value: '—', unit: 'kW', note: mdiNote },
        mdi !== null
          ? {
              label: 'Peak vs contract',
              value: vsContract === null ? '—' : kwhText(vsContract, 1),
              unit: '%',
              note: '',
            }
          : { label: 'Peak vs contract', value: '—', unit: '%', note: mdiNote },
        mdi !== null
          ? {
              label: `Periods above ${DEMAND_WARN_PCT} %`,
              value: String(above.length),
              unit: 'periods',
              note: `of ${bins.filter((b) => b.kw !== null).length} with data`,
            }
          : {
              label: `Periods above ${DEMAND_WARN_PCT} %`,
              value: '—',
              unit: 'periods',
              note: mdiNote,
            },
      ];

      const notes = [
        ...(win.notice ? [win.notice] : []),
        ...scopeNotes(scope),
        ...(devices.length === 0 ? ['The selection has no active meter.'] : []),
        ...(multi
          ? [
              'With several meters the peak is the sum of the meter peaks. The meters may peak at different times, so it can be higher than the real combined peak.',
            ]
          : []),
        ...(incompleteBuckets > 0
          ? [
              `${incompleteBuckets} ${incompleteBuckets === 1 ? 'period has' : 'periods have'} no demand reading from some meters, so the peak there is a lower bound.`,
            ]
          : []),
        ...[...badUnits],
        ...(bins.length > 0 && bins.every((b) => b.kw === null)
          ? ['No demand readings in this period.']
          : []),
      ];

      return {
        title: 'Demand / MDI',
        subtitle: `${rollupLabel(grain)} peak demand, ${rangeText(win.from, win.to)}`,
        generatedAt: toSiteIso(now),
        generatedBy: requester?.name ?? 'Unknown',
        meta: {
          siteName: clip(site.name),
          sourcesText: sourcesText(scope),
          periodText: `${rangeText(win.from, win.to)} (Pakistan Time)`,
          rollupText: rollupLabel(grain),
        },
        kpis,
        chart: {
          kind: 'bar',
          categories: bins.map((b) => b.label),
          series: [
            { name: 'Peak demand', data: bins.map((b) => (b.kw === null ? null : round1(b.kw))) },
          ],
          yName: 'kW',
          unit: 'kW',
          legend: false,
          ...(mdi !== null ? { limit: { value: mdi, label: 'Contract MDI' } } : {}),
        },
        table: {
          headers: [
            'Period',
            multi ? 'Peak demand (kW, sum of meter peaks)' : 'Peak demand (kW)',
            'Occurred at',
            '% of contract',
          ],
          rows: bins.map((b) => [
            b.label,
            b.kw === null ? null : round1(b.kw),
            b.at === null ? null : dateTimeLabel(Date.parse(b.at)),
            pctOf(b.kw),
          ]),
        },
        subTables: [],
        notes: notes.map((n) => clip(n, 500)),
      };
    },
  };
}
