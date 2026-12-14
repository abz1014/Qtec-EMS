import type { ReportModel } from '@qtech-ems/contracts';

/** A small model shaped like the mockup Energy Usage report; used by the report specs. */
export function mockupModel(over: Partial<ReportModel> = {}): ReportModel {
  return {
    title: 'Energy Usage',
    subtitle: 'Daily energy, 1 to 3 December 2026',
    generatedAt: '2026-12-09T10:00:00+05:00',
    generatedBy: 'viewer',
    meta: {
      siteName: 'Demo site',
      sourcesText: 'Site total',
      periodText: '1 Dec 2026 to 3 Dec 2026',
      rollupText: 'Daily',
    },
    kpis: [{ label: 'Energy', value: '1,222', unit: 'kWh' }],
    chart: {
      kind: 'bar',
      categories: ['1 Dec', '2 Dec', '3 Dec'],
      series: [{ name: 'Energy', data: [1234.5, -12.25, 0] }],
      yName: 'Energy',
      unit: 'kWh',
    },
    table: {
      headers: ['Period', 'Source', 'Energy (kWh)', 'Cost (PKR)', 'Note'],
      rows: [
        ['2026-12-01', 'Main incomer', 1234.5, 45678, null],
        ['2026-12-02', '=HYPERLINK("http://x")', -12.25, null, 'partial, gap'],
        ['2026-12-03', 'Café "B" – line', 0, 0, 'ok'],
      ],
      totalRow: ['Total', '', 1222.25, 45678, null],
    },
    subTables: [],
    notes: ['Meter B had a gap on 2 Dec.'],
    ...over,
  };
}

/** A model with `n` rows of one text and one number column. */
export function bigModel(n: number): ReportModel {
  return mockupModel({
    table: {
      headers: ['Row', 'Value'],
      rows: Array.from({ length: n }, (_, i) => [`r${i}`, i]),
    },
  });
}
