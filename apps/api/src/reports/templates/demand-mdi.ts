/**
 * Report template 2, Demand / MDI (B5.4t). Peak demand per period with the time it happened, against the contract
 * MDI. The peak and its time come from `StatsService` (sample_1m up to two days, sample_1h beyond, the minute
 * refined from sample_1m), read for every meter and period in one call of the injected `bucketPeaks` port. With several meters the peak is the sum of the meter
 * peaks (an upper bound of the coincident peak), the same as the cost service and the demand gadget, and the
 * header says so. The contract percentage appears only for the site total.
 */
import {
  resolveLimit,
  siteParts,
  toSiteIso,
  type ReportModel,
  type ReportParams,
  incomersLostByArea,
  noMoneyNote,
  SITE_TIMEZONE,
} from '@qtech-ems/contracts';
import { highestPerKey, splitPartHour } from '../../cost/cost.chunks';
import { COST_DEMAND_KEYS, toKw } from '../../cost/cost.service';
import { type ReportRequester, type ReportTemplate } from '../report.model';
import {
  abortable,
  bucketLabel,
  clip,
  dateTimeLabel,
  numText,
  rangeText,
  reportWindowFor,
  resolveScope,
  rollupLabel,
  round,
  scopeNotes,
  scopeSourcesText,
  trimTrailingEmpty,
  type PortStatEntry,
  type ReportDataPorts,
} from './report-scope';
import { placedSite, replacedNotes, spareNotes } from './report-places';

/** How the Demand report is cut: the calendar month, the billing period until bill dates are used (F-4). */
export const DEMAND_MONTH_NOTE =
  'Days are cut at midnight. A month is the calendar month from the 1st at 00:00 (the billing period).';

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
      const win = await reportWindowFor(ports, params, now, signal);
      const tree = await abortable(signal, () => ports.hierarchy(params.siteId, signal));
      const placed = await placedSite(ports, tree, win, signal);
      const { site, links, raw } = placed;
      const settings = await abortable(signal, () => ports.siteSettings(site.siteId, signal));
      const scope = resolveScope(site, params.sources);
      // share of the contract MDI above which a period counts: the site's MDI warning level, else 90 %
      const warnPct = resolveLimit('mdiAlarmPct', {
        mdiAlarmPct: settings.mdiAlarmPct ?? null,
      }).value;
      const devices = scope.deviceIds;
      const multi = devices.length > 1;
      // no maximum demand for a time without an incomer: a dash, never the feeders' peaks (owner decision 2026-12-26)
      const losses = incomersLostByArea(
        raw.nodes,
        raw.retired,
        scope.sources.map((s) => s.selectionId),
        win.from,
        win.to,
      );
      const lost = losses[0];
      const until = lost?.atMs ?? Infinity;

      const starts = win.buckets.filter((t) => t <= now);
      // the periods that are read: those before the incomer was lost, the last one cut at that instant
      const windows = starts
        .map((ts, bi) => ({
          from: new Date(Math.max(ts, win.from)),
          to: new Date(Math.min(win.buckets[bi + 1] ?? win.to, win.to, until)),
        }))
        .filter((w) => w.from.getTime() < until);
      const badUnits = new Set<string>();
      // the period cut at that instant is read in two pieces when it ends inside an hour (see `splitPartHour`)
      const last = windows.at(-1);
      const pieces =
        last && last.to.getTime() === until
          ? splitPartHour(last.from.getTime(), until).map((p) => ({
              from: new Date(p.s),
              to: new Date(p.e),
            }))
          : [];
      const reads = pieces.length === 2 ? [...windows.slice(0, -1), ...pieces] : windows;
      // One port call for every meter and period (the per-period `stats` calls took 3+ round trips each).
      const found =
        devices.length === 0 || reads.length === 0
          ? []
          : await abortable(signal, () =>
              ports.bucketPeaks(
                { deviceIds: devices, keys: [...COST_DEMAND_KEYS], windows: reads },
                signal,
              ),
            );
      const grid =
        reads === windows
          ? found
          : found.map((w) => [...w.slice(0, -2), highestPerKey(w.slice(-2))]);
      const peaks: PeakCell[] = [];
      for (let bi = 0; bi < windows.length; bi++) {
        for (let di = 0; di < devices.length; di++) {
          const p = pickPeak(grid[di]?.[bi] ?? []);
          for (const u of p.badUnits)
            badUnits.add(
              `Meter "${scope.deviceNames.get(devices[di]!) ?? devices[di]}": demand ${u} is not W, kW or MW`,
            );
          peaks.push({ kw: p.kw, at: p.at });
        }
      }

      // One value per period: the meter's own peak, or the sum of the meter peaks that have data.
      const grain = win.grain;
      const multiDay = grain === 'hour' && win.to - win.from > 86_400_000;
      const multiYear = grain === 'month' && siteParts(win.from).y !== siteParts(win.to - 1).y;
      let incompleteBuckets = 0;
      let bins = starts.map((ts, bi) => {
        const cells =
          bi < windows.length
            ? devices.map((_, di) => peaks[bi * devices.length + di]!)
            : devices.map(() => ({ kw: null, at: null }));
        const have = cells.filter((c) => c.kw !== null);
        // a meter retired before this period starts is out of scope there: its missing reading is not a gap
        const inScope = devices.filter((d) => !((site.countedUntil?.[d] ?? Infinity) <= ts)).length;
        if (have.length < inScope && have.length > 0 && bi < windows.length) incompleteBuckets++;
        const kw = have.length ? have.reduce((a, c) => a + (c.kw as number), 0) : null;
        const at = !multi && have.length === 1 ? have[0]!.at : null;
        return { ts, label: bucketLabel(ts, grain, { multiDay, multiYear }), kw, at };
      });
      bins = trimTrailingEmpty(bins, (b) => b.kw !== null);

      const mdi = scope.siteTotal ? settings.contractMdiKw : null;
      const pctOf = (kw: number | null): number | null =>
        kw === null || mdi === null ? null : round((100 * kw) / mdi, 1);

      const peak = bins.reduce<(typeof bins)[number] | null>(
        (m, b) => (b.kw !== null && (m === null || b.kw > (m.kw as number)) ? b : m),
        null,
      );
      const above = bins.filter(
        (b) => b.kw !== null && mdi !== null && (100 * b.kw) / mdi > warnPct,
      );
      const mdiNote = !scope.siteTotal
        ? 'The contract MDI applies to the site total only'
        : 'Contract MDI not set';
      const vsContract = peak && mdi !== null ? pctOf(peak.kw) : null;

      const kpis: ReportModel['kpis'] = [
        {
          label: 'Peak demand',
          value: peak ? numText(peak.kw, 1) : '—',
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
          ? { label: 'Contract MDI', value: numText(mdi, 0), unit: 'kW', note: '' }
          : { label: 'Contract MDI', value: '—', unit: 'kW', note: mdiNote },
        mdi !== null
          ? {
              label: 'Peak vs contract',
              value: vsContract === null ? '—' : numText(vsContract, 1),
              unit: '%',
              note: '',
            }
          : { label: 'Peak vs contract', value: '—', unit: '%', note: mdiNote },
        mdi !== null
          ? {
              label: `Periods above ${warnPct} %`,
              value: String(above.length),
              unit: 'periods',
              note: `of ${bins.filter((b) => b.kw !== null).length} with data`,
            }
          : {
              label: `Periods above ${warnPct} %`,
              value: '—',
              unit: 'periods',
              note: mdiNote,
            },
      ];

      const notes = [
        // the report stays on midnight (owner answer 5): say which month that is
        DEMAND_MONTH_NOTE,
        ...(win.notice ? [win.notice] : []),
        ...scopeNotes(scope),
        ...losses.map((l) =>
          noMoneyNote(l.name, l.atMs <= win.from ? null : l.atMs, SITE_TIMEZONE, 'maximum demand'),
        ),
        ...replacedNotes(site, links, devices, win, now),
        ...spareNotes(placed, params.sources, win),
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
        ...(!lost && bins.length > 0 && bins.every((b) => b.kw === null)
          ? ['No demand readings in this period.']
          : []),
      ];

      return {
        title: 'Demand / MDI',
        subtitle: `${rollupLabel(grain)} peak demand, ${rangeText(win.from, win.to)}`,
        generatedAt: toSiteIso(now),
        generatedBy: requester?.name ?? 'Unknown',
        meta: {
          siteName: clip(site.siteName),
          sourcesText: scopeSourcesText(scope),
          periodText: `${rangeText(win.from, win.to)} (Pakistan Time)`,
          rollupText: rollupLabel(grain),
        },
        kpis,
        chart: {
          kind: 'bar',
          categories: bins.map((b) => b.label),
          series: [
            { name: 'Peak demand', data: bins.map((b) => (b.kw === null ? null : round(b.kw, 1))) },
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
            b.kw === null ? null : round(b.kw, 1),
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
