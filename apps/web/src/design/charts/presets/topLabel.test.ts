import { BarChart } from 'echarts/charts';
import { GridComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import { LegacyGridContainLabel } from 'echarts/features';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { barOption } from './cartesian';
import { keepTopLabel } from './topLabel';

echarts.use([BarChart, GridComponent, LegacyGridContainLabel, SVGRenderer]);

/** The numbers ECharts writes on a bar chart of this height, drawn without a browser. */
function scaleLabels(height: number, option: Record<string, unknown>): string[] {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 320, height });
  chart.setOption({ ...option, animation: false });
  const svg = chart.renderToSVGString();
  chart.dispose();
  return [...svg.matchAll(/>(\d[\d,]*)<\/text>/g)].map((m) => m[1]!);
}

const build = () =>
  barOption({
    categories: ['Mon', 'Tue', 'Wed'],
    series: [{ name: 'This week', data: [5100, 5200, 3700] }],
    yName: 'kWh',
    unit: 'kWh',
  });

describe('the top number of the scale', () => {
  it('is written on a short plot, where ECharts alone drops it', () => {
    expect(scaleLabels(130, build())).not.toContain('6,000');
    expect(scaleLabels(130, keepTopLabel(build()))).toContain('6,000');
  });

  it('changes nothing on a plot with room for every number', () => {
    expect(scaleLabels(260, keepTopLabel(build()))).toEqual(scaleLabels(260, build()));
  });

  it('is asked of value scales only, one or two', () => {
    const two = keepTopLabel({ yAxis: [{ type: 'value' }, { type: 'category' }] });
    expect(two.yAxis).toEqual([
      { type: 'value', axisLabel: { showMaxLabel: true } },
      { type: 'category' },
    ]);
  });
});
