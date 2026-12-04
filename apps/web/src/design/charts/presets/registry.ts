import { barOption, groupedBarOption, stackedBarOption } from './cartesian';
import { donutOption, pieOption } from './pie';
import { heatmapOption } from './heatmap';
import { hbarOption } from './hbar';
import { lineOption } from './line';
import { lineOverlayBarOption } from './lineOverlayBar';
import { sankeyOption } from './sankey';
import { scatterIticOption } from './scatterItic';
import type { PresetColors } from './colors';
import type * as T from './types';

export interface PresetDataMap {
  bar: T.BarOpts;
  groupedBar: T.BarOpts;
  stackedBar: T.BarOpts;
  hbar: T.HBarOpts;
  pie: T.PieOpts;
  donut: T.PieOpts;
  line: T.LineOpts;
  lineOverlayBar: T.LineOverlayBarOpts;
  heatmap: T.HeatmapOpts;
  scatterItic: T.ScatterIticOpts;
  sankey: T.SankeyOpts;
}
export type PresetName = keyof PresetDataMap;

type Builder<K extends PresetName> = (o: PresetDataMap[K], C?: PresetColors) => T.Opt;
export const PRESET_BUILDERS: { [K in PresetName]: Builder<K> } = {
  bar: barOption,
  groupedBar: groupedBarOption,
  stackedBar: stackedBarOption,
  hbar: hbarOption,
  pie: pieOption,
  donut: donutOption,
  line: lineOption,
  lineOverlayBar: lineOverlayBarOption,
  heatmap: heatmapOption,
  scatterItic: scatterIticOption,
  sankey: sankeyOption,
};

export type EchartsModule =
  'bar' | 'line' | 'pie' | 'heatmap' | 'scatter' | 'sankey' | 'visualMap' | 'dataZoom' | 'markLine';
/** ECharts modules a preset needs beyond grid/tooltip/legend/canvas. */
export const PRESET_MODULES: Record<PresetName, EchartsModule[]> = {
  bar: ['bar', 'markLine'],
  groupedBar: ['bar', 'markLine'],
  stackedBar: ['bar', 'markLine'],
  hbar: ['bar'],
  pie: ['pie'],
  donut: ['pie'],
  line: ['line', 'markLine', 'dataZoom'],
  lineOverlayBar: ['bar', 'line'],
  heatmap: ['heatmap', 'visualMap'],
  scatterItic: ['line', 'scatter'],
  sankey: ['sankey'],
};
