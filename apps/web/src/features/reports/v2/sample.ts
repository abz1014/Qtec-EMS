import { onlineFraction } from '@/shared/live/metersOnline';
import type { ReportTemplateId } from '@qtech-ems/contracts';
import { bucketStarts, sitePartsOf } from '@/features/energy/model';
import type { EnergyGrain } from '@/shared/api/types';
import { bucketText, dateTimeText, kwhText, type ReportView } from './view';

/**
 * Fixed sample bodies of the five Preview templates (DEV-012, until B5.4/B5.5). Every number comes from a
 * deterministic formula of the bucket position, never from the meters, so a Preview report always looks the
 * same for the same period. The document shows the Preview badge next to the title.
 */
export interface SampleInput {
  template: Exclude<ReportTemplateId, 'energy_usage'>;
  from: number;
  /** Exclusive. */
  to: number;
  grain: EnergyGrain;
  /** Meter names in scope (Data Health and Alarm Summary rows); from the hierarchy, never hard-coded. */
  meters: string[];
  now: number;
}

/** Sample contract maximum demand (kW) of the Demand / MDI preview. */
export const SAMPLE_CONTRACT_KW = 2500;
/** Sample emission factor (kg/kWh) of the CO2 preview, shown as "example factor". */
export const SAMPLE_CO2_FACTOR = 0.4;

const wave = (i: number, k: number) => 0.5 + 0.5 * Math.sin(i * 1.7 + k * 2.3);
const r1 = (n: number) => Math.round(n * 10) / 10;

function bucketsOf(i: SampleInput) {
  const starts = bucketStarts({ from: i.from, to: i.to }, i.grain).filter((t) => t <= i.now);
  const multiDay = i.grain === 'hour' && i.to - i.from > 86_400_000;
  const multiYear = i.grain === 'month' && sitePartsOf(i.from).y !== sitePartsOf(i.to - 1).y;
  return starts.map((t, k) => ({ t, k, label: bucketText(t, i.grain, { multiDay, multiYear }) }));
}

const kwhOf = (grain: EnergyGrain, k: number) =>
  Math.round(
    (grain === 'hour' ? 600 : grain === 'day' ? 14_000 : 420_000) * (0.7 + 0.3 * wave(k, 1)),
  );

export function sampleView(i: SampleInput): ReportView {
  const b = bucketsOf(i);
  const n = b.length;
  switch (i.template) {
    case 'demand_mdi': {
      const rows = b.map((x) => ({ ...x, kw: r1(1500 + 900 * wave(x.k, 2)) }));
      const top = rows.reduce(
        (m, x) => (m === null || x.kw > m.kw ? x : m),
        null as (typeof rows)[number] | null,
      );
      const over = rows.filter((x) => x.kw > 0.9 * SAMPLE_CONTRACT_KW).length;
      return {
        kpis: [
          {
            l: 'Peak demand',
            v: kwhText(top?.kw ?? null),
            u: 'kW',
            n: top ? `at ${dateTimeText(top.t + 14 * 3_600_000)}` : '',
          },
          { l: 'Contract MDI', v: kwhText(SAMPLE_CONTRACT_KW), u: 'kW' },
          {
            l: 'Peak vs contract',
            v: top ? kwhText((100 * top.kw) / SAMPLE_CONTRACT_KW, 1) : '—',
            u: '%',
          },
          { l: 'Periods above 90 %', v: String(over), u: `of ${n}` },
        ],
        chart: {
          kind: 'line',
          categories: rows.map((x) => x.label),
          series: [{ name: 'Peak demand', data: rows.map((x) => x.kw) }],
          yName: 'kW',
          unit: 'kW',
          legend: false,
          limit: { value: SAMPLE_CONTRACT_KW, label: `Contract MDI ${SAMPLE_CONTRACT_KW} kW` },
        },
        headers: ['Period', 'Peak demand (kW)', 'Occurred at', '% of contract'],
        rows: rows.map((x) => [
          x.label,
          x.kw,
          dateTimeText(x.t + 14 * 3_600_000),
          r1((100 * x.kw) / SAMPLE_CONTRACT_KW),
        ]),
        notes: [],
      };
    }
    case 'power_factor': {
      const rows = b.map((x) => {
        const kwh = kwhOf(i.grain, x.k);
        const pf = 0.86 + 0.11 * wave(x.k, 3);
        const kvarh = Math.round(kwh * Math.tan(Math.acos(pf)));
        return { ...x, kwh, kvarh, pf: +pf.toFixed(3) };
      });
      const low = rows.filter((x) => x.pf < 0.9).length;
      const mn = rows.reduce(
        (m, x) => (m === null || x.pf < m.pf ? x : m),
        null as (typeof rows)[number] | null,
      );
      const ta = rows.reduce((s, x) => s + x.kwh, 0);
      const tr = rows.reduce((s, x) => s + x.kvarh, 0);
      return {
        kpis: [
          {
            l: 'Average power factor',
            v: (ta / Math.sqrt(ta * ta + tr * tr || 1)).toFixed(3),
            u: '',
          },
          { l: 'Lowest period', v: mn ? mn.pf.toFixed(3) : '-', u: '', n: mn?.label ?? '' },
          { l: 'Periods below 0.90', v: String(low), u: `of ${n}` },
          { l: 'Reactive energy', v: kwhText(tr), u: 'kvarh' },
        ],
        chart: {
          kind: 'line',
          categories: rows.map((x) => x.label),
          series: [{ name: 'Power factor', data: rows.map((x) => x.pf) }],
          yName: 'PF',
          legend: false,
          limit: { value: 0.9, label: 'Target 0.90' },
        },
        headers: ['Period', 'Energy (kWh)', 'Reactive (kvarh)', 'Power factor'],
        rows: rows.map((x) => [x.label, x.kwh, x.kvarh, x.pf]),
        notes: [],
      };
    }
    case 'data_health': {
      const names = i.meters.length ? i.meters : ['Meter 1', 'Meter 2', 'Meter 3'];
      const rows = names.map((name, k) => ({
        name,
        av: r1(88 + 12 * wave(k, 4)),
        online: wave(k, 5) > 0.15,
      }));
      const sorted = rows.slice().sort((a, c) => a.av - c.av);
      const off = rows.filter((r) => !r.online).length;
      const avg = rows.length ? rows.reduce((s, r) => s + r.av, 0) / rows.length : 0;
      return {
        kpis: [
          { l: 'Meters in scope', v: String(rows.length), u: '', n: 'retired excluded' },
          { l: 'Meters online', v: onlineFraction(rows.length - off, rows.length), u: '' },
          { l: 'Offline now', v: String(off), u: '' },
          { l: 'Average availability', v: avg.toFixed(1), u: '%' },
        ],
        chart: {
          kind: 'hbar',
          categories: sorted.map((r) => r.name),
          values: sorted.map((r) => r.av),
          unit: '%',
        },
        headers: ['Meter', 'Status', 'Availability (%)'],
        rows: rows.map((r) => [r.name, r.online ? 'Online' : 'Offline', r.av]),
        notes: [],
      };
    }
    case 'alarm_summary': {
      const names = i.meters.length ? i.meters : ['Meter 1'];
      const types = [
        'Voltage unbalance',
        'Low power factor',
        'Demand above limit',
        'Communication loss',
      ];
      const cnt = {
        H: b.map((x) => Math.round(wave(x.k, 6) * 2)),
        M: b.map((x) => Math.round(wave(x.k, 7) * 3)),
        L: b.map((x) => Math.round(wave(x.k, 8) * 4)),
      };
      const rows = b.flatMap((x) =>
        (['H', 'M', 'L'] as const).flatMap((p) =>
          Array.from({ length: cnt[p][x.k]! }, (_, j) => ({ x, p, j })),
        ),
      );
      const P = { H: 'High', M: 'Medium', L: 'Low' } as const;
      const list = rows
        .slice(0, 300)
        .map(({ x, p, j }, idx) => [
          dateTimeText(x.t + (6 + ((idx + j) % 12)) * 3_600_000),
          names[idx % names.length]!,
          types[idx % types.length]!,
          P[p],
          `${types[idx % types.length]!} (sample)`,
          idx % 5 === 0 ? 'Active' : 'Cleared (acked)',
        ]);
      const high = rows.filter((r) => r.p === 'H').length;
      return {
        kpis: [
          { l: 'Alarms raised', v: String(rows.length), u: '' },
          { l: 'High priority', v: String(high), u: '' },
          { l: 'Still active', v: String(list.filter((r) => r[5] === 'Active').length), u: '' },
          { l: 'Unacknowledged', v: String(list.filter((r) => r[5] === 'Active').length), u: '' },
          { l: 'Most frequent', v: types[0]!, u: '', n: 'sample' },
        ],
        chart: {
          kind: 'stackedBar',
          categories: b.map((x) => x.label),
          series: (['H', 'M', 'L'] as const).map((k, idx) => ({
            name: P[k],
            data: cnt[k],
            color: ['#da5a5a', '#e6a423', '#4f86d9'][idx]!,
          })),
          yName: 'Alarms',
        },
        headers: ['Time', 'Meter', 'Type', 'Priority', 'Message', 'State'],
        rows: list,
        notes: [],
      };
    }
    case 'co2': {
      const rows = b.map((x) => {
        const kwh = kwhOf(i.grain, x.k);
        return { ...x, kwh, tco: +((kwh * SAMPLE_CO2_FACTOR) / 1000).toFixed(3) };
      });
      const kwh = rows.reduce((s, x) => s + x.kwh, 0);
      const tot = rows.reduce((s, x) => s + x.tco, 0);
      const days = Math.max(1, (Math.min(i.to, i.now) - i.from) / 86_400_000);
      return {
        kpis: [
          { l: 'Total emissions', v: kwhText(tot, 2), u: 'tCO2e' },
          { l: 'Emission factor', v: String(SAMPLE_CO2_FACTOR), u: 'kg/kWh', n: 'example factor' },
          { l: 'Energy basis', v: kwhText(kwh), u: 'kWh' },
          { l: 'Average per day', v: kwhText(tot / days, 2), u: 'tCO2e' },
        ],
        chart: {
          kind: 'bar',
          categories: rows.map((x) => x.label),
          series: [{ name: 'Emissions', data: rows.map((x) => x.tco), color: '#2E9E48' }],
          yName: 'tCO2e',
          unit: 'tCO2e',
          legend: false,
        },
        headers: ['Period', 'Energy (kWh)', 'Emissions (tCO2e)'],
        rows: rows.map((x) => [x.label, x.kwh, x.tco]),
        totalRow: ['Total', kwh, +tot.toFixed(3)],
        notes: [],
      };
    }
  }
}
