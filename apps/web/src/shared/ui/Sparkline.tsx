import { useId } from 'react';
import type { HistoryPoint } from '../live/store';

export interface SparklineProps {
  points: HistoryPoint[];
  /** Fixed window so the line scrolls as time passes. Default 5 min. */
  windowMs?: number;
  width?: number;
  height?: number;
  className?: string;
  label?: string;
}

/** Dependency-free SVG sparkline using the power (amber) token. */
export function Sparkline({
  points,
  windowMs = 300_000,
  width = 160,
  height = 44,
  className = '',
  label = 'Power over the last 5 minutes',
}: SparklineProps) {
  const gid = useId();
  if (points.length < 2) {
    return (
      <svg
        role="img"
        aria-label={`${label}: collecting data`}
        viewBox={`0 0 ${width} ${height}`}
        className={className}
      >
        <line
          x1="0"
          x2={width}
          y1={height - 2}
          y2={height - 2}
          stroke="rgb(var(--line) / 0.6)"
          strokeDasharray="3 4"
        />
      </svg>
    );
  }
  const end = points[points.length - 1]!.t;
  const start = end - windowMs;
  const vs = points.map((p) => p.v);
  let lo = Math.min(...vs);
  let hi = Math.max(...vs);
  if (hi - lo < 1e-6) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.15;
  lo -= pad;
  hi += pad;
  const x = (t: number) => ((t - start) / windowMs) * width;
  const y = (v: number) => height - 2 - ((v - lo) / (hi - lo)) * (height - 4);
  const line = points
    .map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`)
    .join('');
  const first = points[0]!;
  const area = `${line}L${x(end).toFixed(1)},${height}L${x(first.t).toFixed(1)},${height}Z`;
  const last = points[points.length - 1]!;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="rgb(var(--power))" stopOpacity="0.35" />
          <stop offset="1" stopColor="rgb(var(--power))" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gid})`} />
      <path
        d={line}
        fill="none"
        stroke="rgb(var(--power))"
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={x(last.t)} cy={y(last.v)} r="2.4" fill="rgb(var(--power))" />
    </svg>
  );
}
