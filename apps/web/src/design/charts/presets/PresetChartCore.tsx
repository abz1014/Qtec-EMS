/** Lazy chunk: the only preset module that imports echarts. Registers just the modules the preset needs. */
import { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import { LegacyGridContainLabel } from 'echarts/features';
import { mergeOption, optionEqual } from './mergeOption';
import { PRESET_BUILDERS, PRESET_MODULES, type EchartsModule, type PresetName } from './registry';
import { keepTopLabel } from './topLabel';
import type { PresetChartProps } from './PresetChart';

echarts.use([
  GridComponent,
  TooltipComponent,
  LegendComponent,
  LegacyGridContainLabel,
  CanvasRenderer,
]);

const loaded = new Set<EchartsModule>();
async function loadModule(m: EchartsModule): Promise<void> {
  switch (m) {
    case 'bar':
      echarts.use((await import('echarts/charts')).BarChart);
      break;
    case 'line':
      echarts.use((await import('echarts/charts')).LineChart);
      break;
    case 'pie':
      echarts.use((await import('echarts/charts')).PieChart);
      break;
    case 'heatmap':
      echarts.use((await import('echarts/charts')).HeatmapChart);
      break;
    case 'scatter':
      echarts.use((await import('echarts/charts')).ScatterChart);
      break;
    case 'sankey':
      echarts.use((await import('echarts/charts')).SankeyChart);
      break;
    case 'visualMap':
      echarts.use((await import('echarts/components')).VisualMapComponent);
      break;
    case 'dataZoom':
      echarts.use((await import('echarts/components')).DataZoomComponent);
      break;
    case 'markLine':
      echarts.use((await import('echarts/components')).MarkLineComponent);
      break;
  }
}
async function ensureModules(preset: PresetName): Promise<void> {
  for (const m of PRESET_MODULES[preset]) {
    if (loaded.has(m)) continue;
    await loadModule(m);
    loaded.add(m);
  }
}

export default function PresetChartCore(props: PresetChartProps) {
  const { preset, height = 260, className, ariaLabel } = props;
  // data and option overrides compare by value: an inline literal must not re-run setOption on every render (a card
  // re-renders on every live reading, and rebuilding its chart each time kept the page busy without end)
  const dataRef = useRef(props.data);
  if (!optionEqual(dataRef.current, props.data)) dataRef.current = props.data;
  const data = dataRef.current;
  const optRef = useRef(props.option);
  if (!optionEqual(optRef.current, props.option)) optRef.current = props.option;
  const option = optRef.current;
  const host = useRef<HTMLDivElement>(null);
  const inst = useRef<echarts.ECharts | null>(null);

  // Modules first: an ECharts instance copies its layout and visual stages when it is created, so a chart
  // type registered afterwards would never draw. `ready` is the preset whose modules are registered.
  const [ready, setReady] = useState<PresetName | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    ensureModules(preset).then(
      () => {
        if (!cancelled) setReady(preset);
      },
      // a chunk that cannot load (offline, stale deploy) must not leave a blank chart
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [preset]);

  // own the instance: created only once the modules are registered, resize with the element, dispose on unmount
  useEffect(() => {
    const el = host.current;
    if (!el || ready === null) return;
    const chart = echarts.init(el, null, { renderer: 'canvas' });
    inst.current = chart;
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (el.clientWidth && el.clientHeight) chart.resize();
      });
      ro.observe(el);
    }
    return () => {
      ro?.disconnect();
      chart.dispose();
      inst.current = null;
    };
  }, [ready]);

  // (re)apply the option whenever preset or data change (after the instance exists)
  useEffect(() => {
    const chart = inst.current;
    if (!chart || ready !== preset) return;
    const build = PRESET_BUILDERS[preset] as (d: unknown) => Record<string, unknown>;
    chart.setOption(keepTopLabel(mergeOption(build(data), option)), true);
  }, [ready, preset, data, option]);

  if (failed)
    return (
      <div className={className} style={{ height, width: '100%' }} role="alert">
        The chart could not be loaded.
      </div>
    );
  return (
    <div
      ref={host}
      className={className}
      style={{ height, width: '100%' }}
      role="img"
      aria-label={ariaLabel ?? `${preset} chart`}
    />
  );
}
