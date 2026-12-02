import { cssColor } from '@/shared/ui';
import { seriesColorSpec } from './model';

/** Resolved colour for the i-th meter (re-resolve after theme changes). */
export function meterColor(i: number, alpha = 1): string {
  const s = seriesColorSpec(i);
  if (s.token) return cssColor(s.token, alpha);
  const hex = s.hex!;
  if (alpha >= 1) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16} ${(n >> 8) & 255} ${n & 255} / ${alpha})`;
}

/** Diagonal-hatch fill for partial buckets; falls back to a translucent colour without canvas. */
export function hatch(
  color: string,
  bg: string,
): string | { image: HTMLCanvasElement; repeat: 'repeat' } {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 8;
    const g = c.getContext('2d');
    if (!g) return bg;
    g.fillStyle = bg;
    g.fillRect(0, 0, 8, 8);
    g.strokeStyle = color;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(-2, 10);
    g.lineTo(10, -2);
    g.moveTo(-2, 2);
    g.lineTo(2, -2);
    g.moveTo(6, 10);
    g.lineTo(10, 6);
    g.stroke();
    return { image: c, repeat: 'repeat' };
  } catch {
    return bg;
  }
}
