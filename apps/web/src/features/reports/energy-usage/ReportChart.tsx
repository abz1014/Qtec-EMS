import { useId } from 'react';
import type { EnergyUsageReportDoc } from '@qtech-ems/contracts';
import { bucketLabel } from '@/features/energy/model';
import { fmtNumber } from '@/shared/lib/format';

const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
const DASH = ['', '6 3', '2 3', '9 3 2 3'];
export const CHART_SERIES = SERIES.length;

const W = 960;
const H = 300;
const M = { l: 64, r: 16, t: 26, b: 40 };

/** A rounded-up axis maximum with four even steps. */
export function niceMax(v: number): { max: number; step: number } {
  if (!(v > 0)) return { max: 1, step: 0.25 };
  const raw = v / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  return { max: step * 4, step };
}

/**
 * Energy per period for the largest sources (up to four, told apart by colour AND line style).
 * Drawn as plain SVG from the report document so it prints identically on A4 and never depends on
 * the screen theme. Missing values break the line; they are never drawn as 0.
 */
export function ReportChart({ doc }: { doc: EnergyUsageReportDoc }) {
  const uid = useId();
  const order = doc.sources
    .map((s, k) => ({ s, k }))
    .filter((x) => x.s.total !== null)
    .sort((a, b) => (b.s.total as number) - (a.s.total as number))
    .slice(0, CHART_SERIES);
  const rows = doc.buckets;
  const all = order.flatMap((o) => rows.map((r) => r.values[o.k] ?? null));
  const peak = Math.max(0, ...all.filter((v): v is number => v !== null));
  if (order.length === 0 || rows.length === 0 || all.every((v) => v === null)) {
    return <p className="q-rpt-empty">No readings in this period, so there is nothing to chart.</p>;
  }
  const { max, step } = niceMax(peak);
  const iw = W - M.l - M.r;
  const ih = H - M.t - M.b;
  const x = (i: number) => M.l + (rows.length === 1 ? iw / 2 : (i * iw) / (rows.length - 1));
  const y = (v: number) => M.t + ih - (v / max) * ih;
  const multiDay = doc.rollup === 'hour' && rows.length > 24;
  const every = Math.max(1, Math.ceil(rows.length / 10));
  const ticks = [0, 1, 2, 3, 4].map((n) => n * step);
  const sentence = `${doc.unit} per ${doc.rollup} for ${order.map((o) => o.s.label).join(', ')}`;
  return (
    <figure className="q-rpt-chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-labelledby={`${uid}-t`}
        preserveAspectRatio="xMidYMid meet"
      >
        <title id={`${uid}-t`}>{sentence}</title>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} stroke="var(--line-solid)" />
            <text x={M.l - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--muted)">
              {fmtNumber(t, step < 1 ? 2 : 0)}
            </text>
          </g>
        ))}
        <text x={M.l - 8} y={12} textAnchor="start" fontSize="11" fill="var(--muted)">
          {doc.unit}
        </text>
        {rows.map((r, i) =>
          i % every === 0 ? (
            <text
              key={r.ts}
              x={x(i)}
              y={H - M.b + 18}
              textAnchor={
                rows.length > 1 && i === rows.length - 1 && i % every === 0
                  ? 'end'
                  : i === 0 && rows.length > 1
                    ? 'start'
                    : 'middle'
              }
              fontSize="11"
              fill="var(--muted)"
            >
              {bucketLabel(Date.parse(r.ts), doc.rollup, multiDay)}
            </text>
          ) : null,
        )}
        {order.map((o, n) => {
          const pts = rows.map((r, i) => ({ i, v: r.values[o.k] ?? null }));
          // one path per run of consecutive values, so a gap stays a gap
          const runs: { i: number; v: number }[][] = [];
          for (const p of pts) {
            if (p.v === null) runs.push([]);
            else {
              if (runs.length === 0) runs.push([]);
              runs[runs.length - 1]!.push(p as { i: number; v: number });
            }
          }
          const color = SERIES[n]!;
          return (
            <g key={o.s.id} fill={color} stroke={color}>
              {runs
                .filter((r) => r.length > 1)
                .map((r) => (
                  <path
                    key={r[0]!.i}
                    d={r
                      .map((p, j) => `${j ? 'L' : 'M'}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`)
                      .join('')}
                    fill="none"
                    strokeWidth="2"
                    strokeDasharray={DASH[n]}
                  />
                ))}
              {pts.map((p) =>
                p.v === null ? null : (
                  <circle
                    key={p.i}
                    cx={x(p.i)}
                    cy={y(p.v)}
                    r={rows.length > 40 ? 1.6 : 3}
                    stroke="none"
                  />
                ),
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className="q-rpt-legend">
        {order.map((o, n) => (
          <span key={o.s.id}>
            <svg width="26" height="10" aria-hidden="true">
              <line
                x1="0"
                x2="26"
                y1="5"
                y2="5"
                stroke={SERIES[n]}
                strokeWidth="2.5"
                strokeDasharray={DASH[n]}
              />
            </svg>
            {o.s.label}
          </span>
        ))}
        {doc.sources.length > order.length && (
          <span className="q-rpt-muted">
            Largest {order.length} of {doc.sources.length} sources. The tables list all of them.
          </span>
        )}
      </figcaption>
    </figure>
  );
}
