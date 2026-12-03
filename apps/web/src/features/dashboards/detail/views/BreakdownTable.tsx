import { Link } from 'react-router-dom';
import { fmtNumber } from '@/shared/lib/format';
import type { SourceUnit } from '../../gadgets/data';
import { sourceLink } from '../ui';

export interface BreakdownRow {
  id: string;
  name: string;
  note: string | null;
  value: number | null;
  status: 'ok' | 'no_data' | 'not_measured';
}

/** Per-source totals with their share of the whole and a bar; a source with no reading says so. */
export function BreakdownTable({
  caption,
  unit,
  rows,
  units,
  total,
}: {
  caption: string;
  unit: string;
  rows: BreakdownRow[];
  units: SourceUnit[];
  total: number | null;
}) {
  const byId = new Map(units.map((u) => [u.id, u]));
  return (
    <section className="gd-sec" aria-label={caption}>
      <h3 className="gd-h3">{caption}</h3>
      <div className="gd-tablewrap gd-short">
        <table className="gx-table gd-table">
          <caption className="gd-sr">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col" className="num">
                {unit}
              </th>
              <th scope="col" className="num">
                Share
              </th>
              <th scope="col">
                <span className="gd-sr">Share bar</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const u = byId.get(r.id);
              const to = u ? sourceLink(u) : null;
              const share = r.value !== null && total ? (r.value / total) * 100 : null;
              return (
                <tr key={r.id}>
                  <th scope="row">
                    {to ? <Link to={to}>{r.name}</Link> : r.name}
                    {r.note && <small className="gd-inline-note"> {r.note}</small>}
                  </th>
                  <td className="num">
                    {r.status === 'ok' ? (
                      fmtNumber(r.value, 1)
                    ) : (
                      <span className="gd-nd">
                        — {r.status === 'no_data' ? 'no data' : 'not measured'}
                      </span>
                    )}
                  </td>
                  <td className="num">{share === null ? '—' : `${fmtNumber(share, 1)}%`}</td>
                  <td className="gd-barcell">
                    {share !== null && (
                      <span
                        className="gd-bar"
                        style={{ ['--w' as string]: `${Math.max(1, share)}%` }}
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
