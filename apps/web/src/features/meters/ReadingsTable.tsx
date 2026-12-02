import { Card, QualityBadge } from '@/shared/ui';
import { fmtNumber } from '@/shared/lib/format';
import { fmtSince } from '@/shared/lib/time';
import { buildReadingRows, problemCount, type Readings } from './model';

const DIGITS: Record<string, number> = { freq: 2, pf_total: 3, pf_total_lead: 0 };

export function ReadingsTable({ readings }: { readings: Readings }) {
  const rows = buildReadingRows(readings);
  const problems = problemCount(readings);
  return (
    <Card as="section" aria-label="Data quality" className="p-0">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-2xl p-5 [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-3">
            <span className="font-display text-base font-semibold">Data quality, all readings</span>
            <span className="text-xs text-dim">{rows.length} tags</span>
          </span>
          <span className="flex items-center gap-3 text-sm">
            {problems > 0 ? (
              <span className="text-warn">
                {problems} {problems === 1 ? 'tag needs' : 'tags need'} attention
              </span>
            ) : (
              <span className="text-good">All tags good</span>
            )}
            <span
              aria-hidden="true"
              className="text-dim transition-transform duration-200 group-open:rotate-180"
            >
              ▾
            </span>
          </span>
        </summary>
        {rows.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-dim">No readings stored for this meter yet.</p>
        ) : (
          <div className="overflow-x-auto px-5 pb-5">
            <table className="w-full min-w-[34rem] text-left text-sm">
              <thead>
                <tr className="border-b border-line/30 text-xs text-dim">
                  <th scope="col" className="py-2 pr-4 font-medium">
                    Tag
                  </th>
                  <th scope="col" className="py-2 pr-4 text-right font-medium">
                    Value
                  </th>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    Unit
                  </th>
                  <th scope="col" className="py-2 pr-4 font-medium">
                    Quality
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Updated
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-b border-line/15 last:border-0">
                    <th scope="row" className="py-2 pr-4 font-normal">
                      <span className="block">{r.label}</span>
                      <span className="text-[11px] text-faint">{r.key}</span>
                    </th>
                    <td className="num py-2 pr-4 text-right font-semibold">
                      {r.value === null ? (
                        <span className="text-faint" aria-label="no value">
                          —
                        </span>
                      ) : (
                        fmtNumber(r.value, DIGITS[r.key] ?? 1)
                      )}
                    </td>
                    <td className="py-2 pr-4 text-dim">{r.unit || ''}</td>
                    <td className="py-2 pr-4">
                      <QualityBadge quality={r.quality} hideGood={false} />
                    </td>
                    <td className="py-2 text-dim" title={r.time ?? undefined}>
                      {r.time ? fmtSince(r.time) : 'never'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </Card>
  );
}
