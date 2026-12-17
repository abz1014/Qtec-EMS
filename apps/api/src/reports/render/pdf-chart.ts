import * as echarts from 'echarts';
import type PDFDocument from 'pdfkit';
import svgToPdf from 'svg-to-pdfkit';
import type { ReportChart } from '@qtech-ems/contracts';
import { cellText } from './format';

/**
 * Charts for the PDF: ECharts server-side rendering to an SVG string (no DOM, no canvas), placed on the page by
 * svg-to-pdfkit 0.1.8 (pinned exactly; it has had no release since 2020, and its only input is SVG made here).
 *
 * FALLBACK (Wave 5 plan, B5.1b risks): if svg-to-pdfkit fails a chart test or gets an advisory, drop it and walk
 * this same SVG with pdfkit's own `doc.path(d)` for each `<path>` and `doc.text` for each `<text>` (rect and
 * line are paths too). Nothing else in this module changes, and the chart tests stay as they are.
 */

const FONT = 'Inter';
const FONT_BOLD = 'Inter-SemiBold';
const GRID = '#E2E6EA';
const AXIS_TEXT = '#4B5563';
const INK = '#1F2933';
const LIMIT = '#C0392B';
export const CHART_PALETTE = [
  '#41934A',
  '#2F6DB5',
  '#D9962B',
  '#8A5BB5',
  '#C8553D',
  '#2A9D9D',
  '#6B7280',
];

/** Fewest decimals (0 to 8) that show every tick exactly, so tiny values are never all labelled "0". */
export function tickDecimals(ticks: readonly number[]): number {
  for (let d = 0; d <= 8; d++)
    if (
      ticks.every(
        (t) => Math.abs(Math.round(t * 10 ** d) / 10 ** d - t) < 1e-9 * Math.max(1, Math.abs(t)),
      )
    )
      return d;
  return 8;
}

const numAt =
  (decimals: number) =>
  (n: number): string =>
    n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

/** The axis name: the unit is shown once (not "kWh (kWh)" when the name already is or holds the unit). */
export function axisName(yName: string, unit?: string): string {
  if (!unit) return yName;
  const esc = unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const has = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, 'u');
  return has.test(yName) ? yName : `${yName} (${unit})`;
}

interface Decimals {
  x?: number;
  y?: number;
}

/** The ECharts option for a model chart. Exported for tests. */
export function chartOption(chart: ReportChart, dec: Decimals = {}): echarts.EChartsCoreOption {
  const base = {
    animation: false,
    backgroundColor: '#FFFFFF',
    textStyle: { fontFamily: FONT, fontSize: 10, color: AXIS_TEXT },
    color: CHART_PALETTE,
  };
  if (chart.kind === 'hbar') {
    return {
      ...base,
      grid: { left: 8, right: 36, top: 22, bottom: 8, containLabel: true },
      xAxis: {
        type: 'value',
        name: chart.unit,
        nameTextStyle: { color: AXIS_TEXT, align: 'right' },
        axisLabel: { formatter: numAt(dec.x ?? 0), color: AXIS_TEXT, fontSize: 10 },
        splitLine: { lineStyle: { color: GRID } },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        axisLabel: { color: AXIS_TEXT, fontSize: 10 },
        data: chart.categories,
        axisLine: { lineStyle: { color: GRID } },
        axisTick: { show: false },
      },
      series: [
        {
          type: 'bar',
          data: chart.values,
          barMaxWidth: 18,
          itemStyle: { color: CHART_PALETTE[0] },
          label: {
            textBorderWidth: 0, // svg-to-pdfkit ignores paint-order and would paint the outline over the text
            color: INK,
            show: true,
            position: 'right',
            formatter: (p: { value: number }) => cellText(p.value),
            fontSize: 9,
          },
        },
      ],
    };
  }
  const showLegend = chart.legend ?? chart.series.length > 1;
  const yName = axisName(chart.yName, chart.unit);
  return {
    ...base,
    legend: showLegend
      ? { top: 0, itemWidth: 12, itemHeight: 8, textStyle: { fontSize: 10 } }
      : undefined,
    grid: { left: 30, right: 30, top: showLegend ? 40 : 28, bottom: 8, containLabel: true },
    xAxis: {
      type: 'category',
      data: chart.categories,
      axisLine: { lineStyle: { color: GRID } },
      axisTick: { show: false },
      axisLabel: { hideOverlap: true, color: AXIS_TEXT, fontSize: 10 },
    },
    yAxis: {
      type: 'value',
      name: yName,
      nameTextStyle: { color: AXIS_TEXT, align: 'left' },
      axisLabel: { formatter: numAt(dec.y ?? 0), color: AXIS_TEXT, fontSize: 10 },
      splitLine: { lineStyle: { color: GRID } },
    },
    series: chart.series.map((s, i) => ({
      name: s.name,
      type: chart.kind === 'line' ? 'line' : 'bar',
      stack: chart.kind === 'stackedBar' ? 'total' : undefined,
      data: s.data,
      barMaxWidth: 26,
      symbolSize: 4,
      connectNulls: false,
      itemStyle: { color: s.color ?? CHART_PALETTE[i % CHART_PALETTE.length] },
      lineStyle: { width: 2 },
      markLine:
        i === 0 && chart.limit
          ? {
              silent: true,
              symbol: 'none',
              lineStyle: { color: LIMIT, type: 'dashed', width: 1.5 },
              label: {
                formatter: chart.limit.label,
                textBorderWidth: 0,
                position: 'insideEndTop',
                color: LIMIT,
                fontSize: 10,
              },
              data: [{ yAxis: chart.limit.value }],
            }
          : undefined,
    })),
  };
}

/** SVG text of the chart, `width` x `height` in points. */
export function chartSvg(chart: ReportChart, width: number, height: number): string {
  const inst = echarts.init(null, undefined, { renderer: 'svg', ssr: true, width, height });
  try {
    inst.setOption(chartOption(chart));
    // Decimals come from the ticks ECharts chose, so a 0.0005 step is labelled 0.0005 and not 0.
    const ticksOf = (axis: 'xAxis' | 'yAxis'): number[] => {
      try {
        const m = (
          inst as unknown as {
            getModel(): {
              getComponent(
                n: string,
                i: number,
              ): { axis: { scale: { getTicks(): { value: number }[] } } };
            };
          }
        ).getModel();
        return m
          .getComponent(axis, 0)
          .axis.scale.getTicks()
          .map((t) => t.value);
      } catch {
        return [];
      }
    };
    const dec: Decimals =
      chart.kind === 'hbar'
        ? { x: tickDecimals(ticksOf('xAxis')) }
        : { y: tickDecimals(ticksOf('yAxis')) };
    inst.setOption(chartOption(chart, dec), true);
    return inst.renderToSVGString();
  } finally {
    inst.dispose();
  }
}

/** Fonts the chart SVG may ask for: the two embedded Inter faces, nothing else. */
const fontCallback = (_family: string, bold: boolean): string => (bold ? FONT_BOLD : FONT);

/**
 * Draws the chart into the box. Returns false (and draws nothing it could not finish) when the chart fails, so
 * the caller can note it and still produce the file.
 */
export function drawChart(
  doc: PDFDocument,
  chart: ReportChart,
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  doc.save();
  try {
    const svg = chartSvg(chart, width, height);
    svgToPdf(doc, svg, x, y, {
      width,
      height,
      preserveAspectRatio: 'xMinYMin meet',
      assumePt: true,
      fontCallback,
    });
    return true;
  } catch {
    return false;
  } finally {
    doc.restore();
  }
}
