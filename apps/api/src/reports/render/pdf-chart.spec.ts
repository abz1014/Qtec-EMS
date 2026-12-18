import type { ReportChart } from '@qtech-ems/contracts';
import { pdfText } from '../../../test/pdf-text';
import { mockupModel } from '../report.fixtures';
import { axisName, chartSvg, tickDecimals } from './pdf-chart';
import { renderPdf } from './pdf';

/** A colour no other part of the page uses, so its fill and stroke operators belong to the chart. */
const SERIES = '#8A5BB5'; // 138 91 181
const SECOND = '#2F6DB5'; // 47 109 181
const LIMIT = '#C0392B'; // 192 57 43

const ops = (raw: string, hex: string, op: 'scn' | 'SCN'): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  // pdfkit writes a colour as three 0..1 floats followed by the operator
  const near = (v: number, x: number | undefined): boolean => Math.abs(v - Number(x)) < 0.001;
  let n = 0;
  for (const m of raw.matchAll(/^([\d.]+) ([\d.]+) ([\d.]+) (scn|SCN)$/gm))
    if (m[4] === op && near(Number(m[1]), r) && near(Number(m[2]), g) && near(Number(m[3]), b)) n++;
  return n;
};

/** Page 1 text between the KPI unit and the table header: the chart's labels, glued back together. */
async function chartPage(
  chart: ReportChart,
): Promise<{ raw: string; text: string; lines: string[] }> {
  const m = mockupModel({
    chart,
    kpis: [],
    table: { headers: ['ZZ'], rows: [['zz']] },
    notes: [],
  });
  const { raw, pages } = pdfText(await renderPdf(m, { compress: false }));
  const lines = (pages[0] as string).split('\n');
  const from = lines.indexOf('Daily');
  const to = lines.indexOf('ZZ');
  const between = lines.slice(from + 1, to);
  return { raw, text: between.join(''), lines: between };
}

const cats = ['Mon', 'Tue', 'Wed', 'Thu'];

describe('PDF charts (ECharts SVG through svg-to-pdfkit)', () => {
  it('bar: vector paths in the series colour, axis labels and axis name as text', async () => {
    const { raw, text } = await chartPage({
      kind: 'bar',
      categories: cats,
      series: [{ name: 'Energy', data: [10, 20, 30, 40], color: SERIES }],
      yName: 'Energy',
      unit: 'kWh',
    });
    expect(ops(raw, SERIES, 'scn')).toBeGreaterThanOrEqual(4); // one filled path per bar
    expect(raw).toMatch(/ [lc]\n[\s\S]*?\nf\n/); // path segments then a fill
    for (const c of cats) expect(text).toContain(c);
    expect(text).toContain('Energy (kWh)');
    expect(text).toContain('40');
  });

  it('line: a stroked vector path in the series colour with curve or line segments', async () => {
    const { raw, text } = await chartPage({
      kind: 'line',
      categories: cats,
      series: [{ name: 'Power', data: [1, null, 3, 4], color: SERIES }],
      yName: 'Power',
      unit: 'kW',
    });
    expect(ops(raw, SERIES, 'SCN')).toBeGreaterThanOrEqual(1);
    for (const c of cats) expect(text).toContain(c);
    expect(text).toContain('Power');
  });

  it('stacked bar: a path set per series and a legend with both names', async () => {
    const { raw, text } = await chartPage({
      kind: 'stackedBar',
      categories: cats,
      series: [
        { name: 'Alpha', data: [1, 2, 3, 4], color: SERIES },
        { name: 'Beta', data: [3, null, 1, 2], color: SECOND },
      ],
      yName: 'Power',
      unit: 'kW',
    });
    expect(ops(raw, SERIES, 'scn')).toBeGreaterThanOrEqual(4);
    expect(ops(raw, SECOND, 'scn')).toBeGreaterThanOrEqual(3); // the null category draws no bar
    expect(text).toContain('Alpha');
    expect(text).toContain('Beta');
    for (const c of cats) expect(text).toContain(c);
  });

  it('hbar: vector bars, category names as text and the value labels', async () => {
    const { raw, text } = await chartPage({
      kind: 'hbar',
      categories: ['Chiller plant', 'Lighting', 'Server room'],
      values: [5200, 3100, 1750],
      unit: 'kWh',
    });
    expect(ops(raw, '#41934A', 'scn')).toBeGreaterThanOrEqual(3);
    for (const c of ['Chiller plant', 'Lighting', 'Server room']) expect(text).toContain(c);
    expect(text).toContain('5,200');
    expect(text).toContain('kWh');
  });

  it('hbar: value labels read like the table cells (1,234.6, not 1,235)', async () => {
    const { text } = await chartPage({
      kind: 'hbar',
      categories: ['A', 'B'],
      values: [1234.56, 2.5],
      unit: 'kWh',
    });
    expect(text).toContain('1,234.6');
    expect(text).toContain('2.500');
  });

  it('limit line: a dashed vector line in its own colour with its label as text', async () => {
    const { raw, text } = await chartPage({
      kind: 'bar',
      categories: cats,
      series: [{ name: 'Demand', data: [10, 20, 30, 40], color: SERIES }],
      yName: 'Demand',
      unit: 'kW',
      limit: { value: 35, label: 'Contract 35 kW' },
    });
    expect(ops(raw, LIMIT, 'SCN')).toBeGreaterThanOrEqual(1);
    expect(raw).toMatch(/\[[\d.\s]+\] [\d.]+ d\n/); // a dash pattern (the limit line)
    expect(text).toContain('Contract 35 kW');
  });

  it('draws no chart colour when the chart has no series (the page is still made)', async () => {
    const { raw } = await chartPage({ kind: 'bar', categories: [], series: [], yName: 'x' });
    expect(ops(raw, SERIES, 'scn')).toBe(0);
  });

  it('makes an SVG that holds the bars as paths and the labels as text elements', () => {
    const svg = chartSvg(
      { kind: 'bar', categories: cats, series: [{ name: 'E', data: [1, 2, 3, 4] }], yName: 'E' },
      700,
      190,
    );
    expect(svg.startsWith('<svg')).toBe(true);
    expect((svg.match(/<path /g) ?? []).length).toBeGreaterThanOrEqual(4);
    for (const c of cats) expect(svg).toContain(`>${c}</text>`);
    expect(svg).toContain('font-family:Inter');
  });
});

describe('chart SVG for svg-to-pdfkit', () => {
  it('has no text outline (paint-order is not supported and would hide the text)', () => {
    for (const chart of [
      { kind: 'hbar', categories: ['A'], values: [5], unit: 'kWh' },
      {
        kind: 'bar',
        categories: ['A'],
        series: [{ name: 'S', data: [1] }],
        yName: 'y',
        limit: { value: 2, label: 'L' },
      },
    ] as const)
      expect(chartSvg(chart as unknown as ReportChart, 300, 150)).not.toContain('paint-order');
  });
});

describe('PDF chart axes (B-4)', () => {
  const svgText = (svg: string): string[] =>
    [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);

  it('tickDecimals picks the fewest decimals that tell the ticks apart', () => {
    expect(tickDecimals([0, 50, 100])).toBe(0);
    expect(tickDecimals([0, 0.5, 1])).toBe(1);
    expect(tickDecimals([0, 0.0005, 0.001, 0.0015])).toBe(4);
    expect(tickDecimals([0, 0.00025, 0.0005])).toBe(5);
  });

  it('tiny values (CO2 hourly, about 0.0016) give distinct tick labels, not a column of 0', () => {
    const svg = chartSvg(
      {
        kind: 'bar',
        categories: ['a', 'b', 'c', 'd'],
        series: [{ name: 'CO2', data: [0.0004, 0.0016, 0.0009, 0.0012] }],
        yName: 'CO2',
        unit: 'tCO2e',
      },
      780,
      190,
    );
    const nums = svgText(svg).filter((t) => /^[\d.,]+$/.test(t));
    expect(nums.length).toBeGreaterThan(2);
    expect(new Set(nums).size).toBe(nums.length); // every tick label differs
    expect(nums.some((t) => t.startsWith('0.00'))).toBe(true);
  });

  it('shows the unit once: "kWh", not "kWh (kWh)"', () => {
    expect(axisName('kWh', 'kWh')).toBe('kWh');
    expect(axisName('Demand (kW)', 'kW')).toBe('Demand (kW)');
    expect(axisName('tCO2e', 'tCO2e')).toBe('tCO2e');
    expect(axisName('Energy', 'kWh')).toBe('Energy (kWh)');
    expect(axisName('Energy', undefined)).toBe('Energy');
  });

  it('the first x label is not cut at the left edge', () => {
    const cats = Array.from(
      { length: 72 },
      (_, i) => `11 Dec ${String(i % 24).padStart(2, '0')}:00`,
    );
    for (const kind of ['line', 'bar'] as const) {
      const svg = chartSvg(
        {
          kind,
          categories: cats,
          series: [{ name: 'kW', data: cats.map((_, i) => i / 1000) }],
          yName: 'Demand',
          unit: 'kW',
        },
        780,
        190,
      );
      const m =
        /text-anchor="middle"[^>]*transform="translate\(([\d.]+) [\d.]+\)"[^>]*>11 Dec 00:00<\/text>/.exec(
          svg,
        );
      expect(m).not.toBeNull();
      // 6 pt per character is generous for 10 pt Inter; the label must start inside the page graphic
      expect(Number(m![1]) - (11 * 6) / 2).toBeGreaterThanOrEqual(0);
    }
  });
});
