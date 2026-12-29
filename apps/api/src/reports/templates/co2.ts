import {
  buildCoverage,
  counterToKwh,
  coverageNote,
  unallocatedExcludedNote,
  type MissingReason,
  type ReportModel,
  type ReportParams,
} from '@qtech-ems/contracts';
import type { ReportRequester, ReportTemplate } from '../report.model';
import {
  abortable,
  mapLimit,
  bucketIndex,
  modelShell,
  numText,
  energyReadGrain,
  reportWindowFor,
  shapeDevice,
  round,
  sumScope,
  type ReportDataPorts,
  heldNotesFor,
} from './report-scope';
import { placedSite, replacedNotes, spareNotes } from './report-places';

/** Brand green of the CO2 chart. */
export const CO2_BRAND_GREEN = '#41934A';

/** kgCO2e = kWh x factor (the carbon gadget's `toCarbon`); the report shows tonnes. */
export const toTonnes = (kwh: number, factorKgPerKwh: number): number =>
  (kwh * factorKgPerKwh) / 1000;

/** Meters read at once. */
const ENERGY_CONCURRENCY = 4;

async function build(
  ports: ReportDataPorts,
  params: ReportParams,
  signal: AbortSignal,
  requester?: ReportRequester,
): Promise<ReportModel> {
  const now = ports.now();
  const w = await reportWindowFor(ports, params, now, signal);
  const placed = await placedSite(
    ports,
    await abortable(signal, () => ports.hierarchy(params.siteId, signal)),
    w,
    signal,
  );
  const { site: snap, links } = placed;
  const scope = sumScope(snap, params.sources);
  const held = await heldNotesFor(ports, scope.deviceIds, ['e_act_del'], w, signal);
  const notes = [
    ...held,
    ...w.notes,
    ...scope.notes,
    ...replacedNotes(snap, links, scope.deviceIds, w, now),
    ...spareNotes(placed, params.sources, w),
  ];

  // replaced meters that had left their place before the period, or had not come to it: no energy is no lost link.
  // (The newest meter of a place means the place with its history, so only an old meter can be "not there yet".)
  const old = new Set(links.map((l) => l.oldDeviceId));
  const gone = new Set([
    ...links.filter((l) => new Date(l.oldEndAt).getTime() <= w.from).map((l) => l.oldDeviceId),
    ...links
      .filter((l) => old.has(l.newDeviceId) && new Date(l.newStartAt).getTime() >= w.to)
      .map((l) => l.newDeviceId),
  ]);

  const factor = (await abortable(signal, () => ports.siteSettings(snap.siteId, signal)))
    .emissionFactorKgPerKwh;

  // Per bucket kWh: the sum of the resolved meters' buckets; a bucket no meter has a value for stays null.
  const kwh: (number | null)[] = w.buckets.map(() => null);
  const end = Math.min(w.to, now);
  let incomplete = false;
  let unalloc = 0;
  if (scope.deviceIds.length > 0 && end > w.from) {
    const ids = scope.deviceIds;
    const results = await mapLimit(ids, ENERGY_CONCURRENCY, signal, (deviceId) =>
      abortable(signal, async () => {
        // a production window's days and months are added up from hours (F-1c)
        const r = await ports.deviceEnergy(
          {
            siteId: snap.siteId,
            deviceId,
            from: new Date(w.from),
            to: new Date(end),
            grain: energyReadGrain(w),
          },
          signal,
        );
        return { ...r, device: shapeDevice(w, r.device) };
      }),
    );
    // B-2: a meter with no energy at all in the period is named next to the total (the report has no live link state)
    // a meter retired before the period (a dated retirement) is out of scope, never listed as missing (OD-11)
    const coverage = buildCoverage(
      ids
        // map first, filter after: `k` must stay the index of the id in `ids`, which is the order of `results`
        .map((id, k) => {
          const dev = results[k]?.device;
          const hasData = (dev?.series ?? []).some((b) => b.energy !== null);
          return {
            id,
            name: snap.devices.find((d) => d.id === id)?.name ?? id,
            hasData,
            // the short reason (owner answers 11, 28): why the meter has no or too little data
            reason: (dev?.reason ?? results[k]?.reason ?? null) as MissingReason | null,
            ...(hasData && dev?.coverage !== undefined ? { pct: dev.coverage } : {}),
          };
        })
        .filter((m) => !snap.retiredBefore?.includes(m.id) && !(gone.has(m.id) && !m.hasData)),
    );
    for (const id of ids.filter((d) => gone.has(d)))
      if (!results[ids.indexOf(id)]?.device?.series.some((b) => b.energy !== null))
        notes.push(
          `${snap.devices.find((d) => d.id === id)?.name ?? id}: not at the place in this period.`,
        );
    const covNote = coverageNote(coverage);
    if (covNote) notes.push(`The total is partial: ${covNote}.`);
    for (const r of results) {
      for (const text of r.warnings) if (!notes.includes(text)) notes.push(text);
      const d = r.device;
      if (!d) continue;
      unalloc += d.unallocated ?? 0;
      const unit = d.unit ?? 'kWh';
      for (const b of d.series) {
        const i = bucketIndex(w.buckets, Date.parse(b.ts));
        // The bucket that contains now is still filling; its gap is not a data problem.
        const bucketEnd = i >= 0 ? (w.buckets[i + 1] ?? w.to) : 0;
        if (!b.complete && bucketEnd <= now) incomplete = true;
        if (i < 0 || b.energy === null) continue;
        const v = b.energyKwh ?? counterToKwh(unit, Number(b.energy));
        if (v === null || !Number.isFinite(v)) continue;
        kwh[i] = (kwh[i] ?? 0) + v;
      }
    }
  }
  if (unalloc > 0) notes.push(`${unallocatedExcludedNote(unalloc, 'kWh', 'CO2')}.`);
  if (incomplete)
    notes.push('Some periods have incomplete meter data; their energy may be understated.');
  if (scope.deviceIds.length === 0)
    notes.push('No active meter is selected, so there is no energy to convert.');

  // Only periods that have started (a future bucket has no data and is not shown).
  const shown = w.buckets.map((t, i) => i).filter((i) => (w.buckets[i] as number) <= now);
  const hasFactor = factor !== null && Number.isFinite(factor);
  if (!hasFactor) notes.push('No emission factor set');

  const kwhShown = shown.map((i) => kwh[i] ?? null);
  const measured = kwhShown.filter((v): v is number => v !== null);
  const totalKwh = measured.length ? measured.reduce((s, v) => s + v, 0) : null;
  const tOf = (v: number | null): number | null =>
    hasFactor && v !== null ? round(toTonnes(v, factor), 3) : null;
  const totalT = hasFactor && totalKwh !== null ? round(toTonnes(totalKwh, factor), 3) : null;
  const days = Math.max(1, (Math.min(w.to, now) - w.from) / 86_400_000);

  const rows = shown.map((i, k) => [
    w.labels[i] as string,
    kwhShown[k] === null ? null : round(kwhShown[k] as number, 3),
    tOf(kwhShown[k] ?? null),
  ]);

  return {
    ...modelShell(
      'CO2',
      `Carbon emissions, ${w.periodText}`,
      snap,
      w,
      scope.sourcesText,
      now,
      requester,
    ),
    kpis: [
      { label: 'Total emissions', value: numText(totalT, 2), unit: totalT === null ? '' : 'tCO2e' },
      {
        label: 'Emission factor',
        value: hasFactor ? String(factor) : '—',
        unit: hasFactor ? 'kg/kWh' : '',
      },
      {
        label: 'Energy basis',
        value: numText(totalKwh === null ? null : round(totalKwh, 0)),
        unit: totalKwh === null ? '' : 'kWh',
      },
      {
        label: 'Average per day',
        value: numText(totalT === null ? null : totalT / days, 2),
        unit: totalT === null ? '' : 'tCO2e',
      },
    ],
    chart: {
      kind: 'bar',
      categories: shown.map((i) => w.labels[i] as string),
      series: [
        { name: 'Emissions', data: rows.map((r) => r[2] as number | null), color: CO2_BRAND_GREEN },
      ],
      yName: 'tCO2e',
      unit: 'tCO2e',
      legend: false,
    },
    table: {
      headers: ['Period', 'Energy (kWh)', 'Emissions (tCO2e)'],
      rows,
      totalRow: ['Total', totalKwh === null ? null : round(totalKwh, 3), totalT],
    },
    subTables: [],
    notes,
  };
}

export const co2Template: ReportTemplate<ReportDataPorts> = {
  id: 'co2',
  label: 'CO2',
  description: 'Carbon emissions from the energy used.',
  build,
};
