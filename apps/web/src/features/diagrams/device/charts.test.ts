import { describe, expect, it } from 'vitest';
import { buildPalette } from '@/design/charts';
import { buildBulletOption } from './charts';

describe('buildBulletOption', () => {
  it('places limit labels above the plot, clear of the axis ticks and each other', () => {
    const opt = buildBulletOption({
      rows: [{ label: 'L1', value: 230 }],
      lo: 207,
      hi: 253,
      nominal: 230,
      unit: 'V',
      palette: buildPalette(() => ''),
      reducedMotion: true,
    }) as {
      series: { markLine: { data: { label: { position: string; align: string } }[] } }[];
    };
    const labels = opt.series[0]!.markLine.data.map((d) => d.label);
    expect(labels.every((l) => l.position === 'start')).toBe(true);
    expect(labels.map((l) => l.align)).toEqual(['right', 'center', 'left']);
  });

  it('escapes HTML in tooltip names (labels can come from user-provided names)', () => {
    const opt = buildBulletOption({
      rows: [{ label: '<img src=x onerror=alert(1)>', value: 230 }],
      lo: 207,
      hi: 253,
      nominal: 230,
      unit: 'V',
      palette: buildPalette(() => ''),
      reducedMotion: true,
    }) as unknown as {
      tooltip: { formatter: (a: { name: string; value: number | null }) => string };
    };
    const html = opt.tooltip.formatter({ name: '<img src=x onerror=alert(1)>', value: 230 });
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });
});
