import type { ComponentProps, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { EChart } from '@/design/charts';
import { fmtNumber } from '@/shared/lib/format';
import type { SourceUnit } from '../gadgets/data';
import type { DetailTableSpec, SummaryItem } from './types';

/** The main chart: an image to assistive tech (the data table below is its text alternative). */
export function DetailChart({
  option,
  label,
}: {
  option: ComponentProps<typeof EChart>['option'];
  label: string;
}) {
  return (
    <div className="gd-chart" role="img" aria-label={label}>
      <EChart option={option} height="100%" />
    </div>
  );
}

export function SummaryStrip({ items }: { items: SummaryItem[] }) {
  return (
    <dl className="gd-sum" aria-label="Summary">
      {items.map((s) => (
        <div key={s.label} className="gd-sum-i">
          <dt>{s.label}</dt>
          <dd data-empty={s.value === '—' ? 'true' : undefined}>{s.value}</dd>
          {s.note && <small>{s.note}</small>}
        </div>
      ))}
    </dl>
  );
}

function Cell({ v, digits, numeric }: { v: unknown; digits: number; numeric?: boolean }) {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)))
    return (
      <span className="gd-nd" aria-label="no data">
        —
      </span>
    );
  if (typeof v === 'number') return <>{fmtNumber(v, digits)}</>;
  return <>{numeric ? String(v) : String(v)}</>;
}

/** Scrollable, focusable and labelled; the same rows are exported as CSV. */
export function DetailTable({ spec }: { spec: DetailTableSpec }) {
  return (
    <div className="gd-sec">
      <h3 className="gd-h3">{spec.caption}</h3>
      <div
        className="gd-tablewrap"
        role="region"
        aria-label={`${spec.caption}, scrollable data table`}
        tabIndex={0}
      >
        <table className="gx-table gd-table">
          <caption className="gd-sr">{spec.caption}</caption>
          <thead>
            <tr>
              {spec.columns.map((c) => (
                <th key={c.label} scope="col" className={c.numeric ? 'num' : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {spec.rows.map((r, i) => (
              <tr key={i}>
                {spec.columns.map((c, k) => {
                  if (c.render)
                    return (
                      <td key={c.label} className={c.numeric ? 'num' : undefined}>
                        {c.render(i)}
                      </td>
                    );
                  const to = c.href?.(i) ?? null;
                  const cell = <Cell v={r[k]} digits={c.digits ?? 1} numeric={c.numeric} />;
                  const body = to ? <Link to={to}>{cell}</Link> : cell;
                  return k === 0 ? (
                    <th key={c.label} scope="row" className={c.numeric ? 'num' : undefined}>
                      {body}
                    </th>
                  ) : (
                    <td key={c.label} className={c.numeric ? 'num' : undefined}>
                      {body}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** A tiny line of per-bucket values; gaps (null) break the line instead of dropping to zero. */
export function Sparkline({ values, label }: { values: Array<number | null>; label: string }) {
  const w = 120;
  const h = 28;
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0)
    return (
      <span className="gd-nd" aria-label="no data">
        —
      </span>
    );
  const lo = Math.min(...present);
  const hi = Math.max(...present);
  const span = hi - lo || 1;
  const x = (i: number) => (values.length <= 1 ? w / 2 : (i / (values.length - 1)) * (w - 4) + 2);
  const y = (v: number) => h - 3 - ((v - lo) / span) * (h - 6);
  const segs: string[] = [];
  let cur: string[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (cur.length) segs.push(cur.join(' '));
      cur = [];
    } else cur.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (cur.length) segs.push(cur.join(' '));
  return (
    <svg
      className="gd-spark"
      viewBox={`0 0 ${w} ${h}`}
      width={w}
      height={h}
      role="img"
      aria-label={label}
    >
      {segs.map((s, i) =>
        s.includes(' ') ? (
          <polyline key={i} points={s} fill="none" />
        ) : (
          <circle key={i} cx={s.split(',')[0]} cy={s.split(',')[1]} r="1.6" />
        ),
      )}
    </svg>
  );
}

/** Where a source leads: a single meter opens its device page, a node opens the Diagrams landing. */
export function sourceLink(u: SourceUnit): string | null {
  if (u.deviceIds.length === 1) return `/diagrams/devices/${encodeURIComponent(u.deviceIds[0]!)}`;
  if (u.deviceIds.length > 1) return `/diagrams?node=${encodeURIComponent(u.id)}`;
  return null;
}

export function SourceLinks({ units, max = 8 }: { units: SourceUnit[]; max?: number }): ReactNode {
  if (units.length === 0) return null;
  const shown = units.slice(0, max);
  return (
    <ul className="gd-sources" aria-label="Sources">
      {shown.map((u) => {
        const to = sourceLink(u);
        return (
          <li key={u.id}>
            {to ? <Link to={to}>{u.name}</Link> : <span>{u.name}</span>}
            {u.note && <small>{u.note}</small>}
          </li>
        );
      })}
      {units.length > max && <li className="gd-more">+{units.length - max} more</li>}
    </ul>
  );
}
