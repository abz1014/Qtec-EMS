import type { TariffChangePreview, TariffCostParts } from '@qtech-ems/contracts';
import { useEffect, useRef } from 'react';

const pkr = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 });
const amount = (n: number | null) => (n === null ? '—' : pkr.format(n));
const difference = (was: number | null, will: number | null) => {
  if (was === null || will === null) return '—';
  const d = Math.round((will - was) * 100) / 100;
  return `${d > 0 ? '+' : ''}${pkr.format(d)}`;
};
const monthName = new Intl.DateTimeFormat('en-GB', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const PARTS: { key: keyof TariffCostParts; label: string }[] = [
  { key: 'energy', label: 'Energy' },
  { key: 'mdi', label: 'MDI charge' },
  { key: 'fixed', label: 'Fixed charge' },
  { key: 'total', label: 'Total' },
];

const INTRO = {
  save: 'Nothing is saved yet. Check the months, then press Confirm and save.',
  first:
    'Nothing is saved yet. Check the months, then press Confirm and save. These first rates apply to all past readings too.',
  delete:
    'Nothing is deleted yet. A deleted version cannot be brought back; you would have to enter it again.',
};

/** The months a change would reprice, shown before it is saved. */
export function ChangeReview({
  preview,
  intent,
}: {
  preview: TariffChangePreview;
  intent: keyof typeof INTRO;
}) {
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => top.current?.focus(), [preview.confirm]);
  return (
    <div data-testid="change-review">
      <h3 className="k2-h" ref={top} tabIndex={-1}>
        Months that change
      </h3>
      <p className="k2-note">
        <b>{INTRO[intent]}</b>
        {preview.months.length === 0 && ' No past month changes.'}
      </p>
      {preview.noCostAfter && (
        <p role="alert" className="k2-msg bad">
          After this no energy cost is shown any more, because no energy rates are left.
        </p>
      )}
      {preview.months.length > 0 && (
        <p className="k2-note">
          Amounts are in PKR for the whole site, by calendar month from midnight on the 1st. A dash
          means it cannot be computed (no readings or no rate). Reports already saved do not change.
        </p>
      )}
      {preview.months.length > 0 && (
        <div
          className="k2-scroll"
          tabIndex={0}
          role="region"
          aria-label="Months that change, scrolls sideways"
        >
          <table className="k2-tbl" aria-label="Months that change">
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col">Cost</th>
                <th scope="col">Old</th>
                <th scope="col">New</th>
                <th scope="col">Difference</th>
              </tr>
            </thead>
            {preview.months.map((m) => (
              <tbody key={m.month}>
                {PARTS.map((part, i) => (
                  <tr key={part.key}>
                    {i === 0 && (
                      <th scope="rowgroup" rowSpan={PARTS.length}>
                        {monthName.format(new Date(`${m.month}-01T00:00:00Z`))}
                        {m.soFar && <span className="k2-note"> so far</span>}
                        {m.incomplete && <span className="k2-note"> incomplete data</span>}
                      </th>
                    )}
                    <td>{part.label}</td>
                    <td>{amount(m.old[part.key])}</td>
                    <td>{amount(m.new[part.key])}</td>
                    <td>{difference(m.old[part.key], m.new[part.key])}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </div>
  );
}
