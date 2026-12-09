import type { NodeEnergyDevice, ReportModel, ReportParams } from '@qtech-ems/contracts';
import type { ReportRequester, ReportTemplate } from '../report.model';
import {
  abortable,
  bucketIndex,
  modelShell,
  numText,
  reportWindow,
  round,
  sumScope,
  type ScopePorts,
} from './report-scope';

/** Brand green of the CO2 chart. */
export const CO2_BRAND_GREEN = '#41934A';

export interface Co2Ports extends ScopePorts {
  /** The site's emission factor (kg CO2e per kWh), null when none is set. */
  emissionFactor(siteId: string, signal: AbortSignal): Promise<number | null>;
  /**
   * One meter's energy: the call `GET /energy/nodes` makes with `deviceId=` and `COST_ENERGY_TAG`
   * (`NodeEnergyService.nodeEnergy`), in the style of `CostService.hourlyEnergy`. A meter without a kWh counter
   * (404/400 from the service) is not an error: the adapter returns `device: null` and a warning for it.
   */
  nodeEnergy(
    q: {
      siteId: string;
      deviceId: string;
      from: Date;
      to: Date;
      grain: 'hour' | 'day' | 'month';
    },
    signal: AbortSignal,
  ): Promise<{ device: NodeEnergyDevice | null; warnings: string[] }>;
}

/** kgCO2e = kWh x factor (the carbon gadget's `toCarbon`); the report shows tonnes. */
export const toTonnes = (kwh: number, factorKgPerKwh: number): number =>
  (kwh * factorKgPerKwh) / 1000;

/** Meters read at once. */
const ENERGY_CONCURRENCY = 4;
const UNIT_TO_KWH: Record<string, number> = { kWh: 1, Wh: 1 / 1000 };

async function build(
  ports: Co2Ports,
  params: ReportParams,
  signal: AbortSignal,
  requester?: ReportRequester,
): Promise<ReportModel> {
  const now = ports.now();
  const w = reportWindow(params, now);
  const snap = await abortable(signal, () => ports.hierarchy(params.siteId, signal));
  const scope = sumScope(snap, params.sources);
  const notes = [...w.notes, ...scope.notes];

  const factor = await abortable(signal, () => ports.emissionFactor(snap.siteId, signal));

  // Per bucket kWh: the sum of the resolved meters' buckets; a bucket no meter has a value for stays null.
  const kwh: (number | null)[] = w.buckets.map(() => null);
  const end = Math.min(w.to, now);
  let incomplete = false;
  if (scope.deviceIds.length > 0 && end > w.from) {
    const ids = scope.deviceIds;
    const results: Awaited<ReturnType<Co2Ports['nodeEnergy']>>[] = [];
    for (let k = 0; k < ids.length; k += ENERGY_CONCURRENCY) {
      const chunk = ids.slice(k, k + ENERGY_CONCURRENCY);
      results.push(
        ...(await Promise.all(
          chunk.map((deviceId) =>
            abortable(signal, () =>
              ports.nodeEnergy(
                {
                  siteId: snap.siteId,
                  deviceId,
                  from: new Date(w.from),
                  to: new Date(end),
                  grain: w.grain,
                },
                signal,
              ),
            ),
          ),
        )),
      );
    }
    for (const r of results) {
      for (const text of r.warnings) if (!notes.includes(text)) notes.push(text);
      const d = r.device;
      if (!d) continue;
      const unit = UNIT_TO_KWH[d.unit ?? 'kWh'];
      for (const b of d.series) {
        const i = bucketIndex(w.buckets, Date.parse(b.ts));
        // The bucket that contains now is still filling; its gap is not a data problem.
        const bucketEnd = i >= 0 ? (w.buckets[i + 1] ?? w.to) : 0;
        if (!b.complete && bucketEnd <= now) incomplete = true;
        if (i < 0 || b.energy === null) continue;
        const v = b.energyKwh ?? (unit === undefined ? null : Number(b.energy) * unit);
        if (v === null || !Number.isFinite(v)) continue;
        kwh[i] = (kwh[i] ?? 0) + v;
      }
    }
  }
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

export const co2Template: ReportTemplate<Co2Ports> = {
  id: 'co2',
  label: 'CO2',
  description: 'Carbon emissions from the energy used.',
  build,
};
