import type { Point } from '@/design/charts';

/** A tiny filled line of a series over a fixed time window; gaps (null) break the line instead of dropping to zero. */
export function MiniSpark({
  points,
  from,
  to,
  label,
}: {
  points: Point[];
  from: number;
  to: number;
  label: string;
}) {
  const present = points.filter((p): p is [number, number] => p[1] !== null);
  if (present.length < 2) return null;
  const lo = Math.min(...present.map((p) => p[1]));
  const hi = Math.max(...present.map((p) => p[1]));
  const span = hi - lo || 1;
  const w = 200;
  const h = 40;
  const x = (t: number) => ((t - from) / Math.max(1, to - from)) * w;
  const y = (v: number) => h - 3 - ((v - lo) / span) * (h - 8);
  const segs: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  for (const [t, v] of points) {
    if (v === null) {
      if (cur.length) segs.push(cur);
      cur = [];
    } else cur.push([x(t), y(v)]);
  }
  if (cur.length) segs.push(cur);
  const line = (s: Array<[number, number]>) =>
    s.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join('');
  return (
    <svg
      className="gx-spark"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      {segs.map((s, i) => (
        <g key={i}>
          {s.length > 1 && (
            <path
              className="gx-spark-a"
              d={`${line(s)}L${s[s.length - 1]![0].toFixed(1)},${h}L${s[0]![0].toFixed(1)},${h}Z`}
            />
          )}
          <path d={line(s)} />
        </g>
      ))}
    </svg>
  );
}
