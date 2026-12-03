import { describe, expect, it } from 'vitest';
import { buildPalette } from '@/design/charts';
import { buildSiteLoadOption } from './heroChart';

describe('buildSiteLoadOption', () => {
  it('uses the series-1 colour with a gradient fill', () => {
    const p = buildPalette(() => '');
    const opt = buildSiteLoadOption([{ t: 1, v: 10 }], p) as {
      series: {
        lineStyle: { color: string };
        areaStyle: { color: { colorStops: { color: string }[] } };
      }[];
    };
    const s = opt.series[0]!;
    expect(s.lineStyle.color).toBe(p.series[0]);
    const [top, bottom] = s.areaStyle.color.colorStops;
    expect(top!.color).toMatch(/^rgba\(62,120,194,0\.35\)$/);
    expect(bottom!.color).toMatch(/^rgba\(62,120,194,0\.02\)$/);
  });
});
