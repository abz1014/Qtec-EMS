/**
 * The symbols of the one-line: breaker, transformer and utility supply, each with its box, standing or lying on
 * its side. Replace a drawing here; the layout only needs the boxes to stay the size they are.
 */
import { SLD_SVG } from '@/design/icons/sldMarkup';

/** The breaker's box at scale 1: connected at the middle of its short sides. */
export const BREAKER = { w: 14, h: 22 };

export function Breaker({
  cx,
  cy,
  k,
  lying = false,
}: {
  cx: number;
  cy: number;
  k: number;
  lying?: boolean;
}) {
  const y = cy - BREAKER.h / 2;
  return (
    <g
      className="dg-breaker"
      transform={`translate(${cx} ${cy}) rotate(${lying ? -90 : 0}) scale(${k}) translate(${-cx} ${-cy})`}
    >
      <rect x={cx - BREAKER.w / 2} y={y} width={BREAKER.w} height={BREAKER.h} fill="#fff" />
      <path className="dg-zig" d={`M${cx} ${y}v3l-5 3 10 5-10 5 5 3v3`} fill="none" />
      <circle cx={cx} cy={y} r={1.8} fill="#111" />
      <circle cx={cx} cy={y + BREAKER.h} r={1.8} fill="#111" />
    </g>
  );
}

/** Two circles of radius `r`, their centres `step` apart, around (cx, cy). */
export function Transformer({
  cx,
  cy,
  r,
  step,
  lying = false,
}: {
  cx: number;
  cy: number;
  r: number;
  step: number;
  lying?: boolean;
}) {
  return (
    <>
      {[-step / 2, step / 2].map((d) => (
        <circle
          key={d}
          cx={lying ? cx + d : cx}
          cy={lying ? cy : cy + d}
          r={r}
          fill={d < 0 ? '#fff' : 'none'}
          stroke="#111"
          strokeWidth={1.8}
        />
      ))}
    </>
  );
}

/** The utility supply, a square of `size` around (cx, cy). The markup is a trusted constant. */
export function Supply({ cx, cy, size }: { cx: number; cy: number; size: number }) {
  const svg = SLD_SVG.utility.replace(
    'width="48" height="48"',
    `x="${cx - size / 2}" y="${cy - size / 2}" width="${size}" height="${size}"`,
  );
  return <g dangerouslySetInnerHTML={{ __html: svg }} />;
}
