import { useState } from 'react';
import {
  COVERAGE_NAMED_MAX,
  coverageNote,
  coverageNoteFull,
  type MeterCoverage,
} from '@qtech-ems/contracts';

/**
 * Next to a total that adds up several meters: which meters have no data, or too little of the period, and why
 * (OD-11, plan items B-2 and F-10). Up to 3 meters are named, the rest is "+N more"; a click on the note shows the
 * full list (owner answer 9). Visible text, so it is also read by screen readers; renders nothing when nothing is
 * missing.
 */
export function CoverageNote({
  coverage,
  className = 'text-[11px] text-muted',
}: {
  coverage: MeterCoverage | null | undefined;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const text = coverageNote(coverage);
  if (!text) return null;
  const all = coverageNoteFull(coverage) ?? [];
  const more = all.length > COVERAGE_NAMED_MAX; // the note says "+N more" for exactly these
  return (
    <p className={className} data-testid="coverage-note">
      {more ? (
        <button
          type="button"
          className="text-left underline decoration-dotted"
          aria-expanded={open}
          title="Show every meter"
          onClick={() => setOpen((v) => !v)}
        >
          {text}
        </button>
      ) : (
        text
      )}
      {more && open && (
        <span className="block" data-testid="coverage-note-full">
          {all.join('; ')}
        </span>
      )}
    </p>
  );
}
