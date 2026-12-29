import type { Opt } from './types';

/**
 * On a short plot the labels of the value scale touch each other, and ECharts then drops the top one, so the
 * reader cannot tell how high the scale goes. With `showMaxLabel` it drops the label below the top instead.
 * A scale whose labels do not touch is drawn as before. Applied when drawing: the preset builders stay equal
 * to the mockup's charts.js.
 */
export function keepTopLabel(option: Opt): Opt {
  const keep = (axis: unknown): unknown => {
    const a = axis as Opt | undefined;
    if (a?.type !== 'value') return axis;
    return { ...a, axisLabel: { ...(a.axisLabel as Opt), showMaxLabel: true } };
  };
  const y = option.yAxis;
  if (y === undefined) return option;
  return { ...option, yAxis: Array.isArray(y) ? y.map(keep) : keep(y) };
}
