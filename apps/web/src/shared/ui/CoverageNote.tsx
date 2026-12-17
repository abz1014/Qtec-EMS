import { coverageNote, type MeterCoverage } from '@qtech-ems/contracts';

/**
 * Next to a total that adds up several meters: which meters have no data (OD-11, plan item B-2).
 * Visible text, so it is also read by screen readers; renders nothing when no meter is missing.
 */
export function CoverageNote({
  coverage,
  className = 'text-[11px] text-muted',
}: {
  coverage: MeterCoverage | null | undefined;
  className?: string;
}) {
  const text = coverageNote(coverage);
  if (!text) return null;
  return (
    <p className={className} data-testid="coverage-note">
      {text}
    </p>
  );
}
