import type { PeriodPreset } from '@qtech-ems/contracts';
import { periodOptionLabel, usePeriodCutContext } from './periodCut';
import { GADGET_PERIOD_TITLES } from './periodText';

export interface PeriodSelectProps {
  /** Allowlist: only these presets are offered. */
  periods: readonly PeriodPreset[];
  value: PeriodPreset;
  onChange: (p: PeriodPreset) => void;
  /** Accessible name; the mockup uses "Period". */
  label?: string;
}

/**
 * The period dropdown of a gadget header. A native select on purpose: the mockup uses one, so keyboard
 * handling (arrows, Enter, Esc, type-ahead) and the box size come from the browser.
 */
export function PeriodSelect({ periods, value, onChange, label = 'Period' }: PeriodSelectProps) {
  const allowed = new Set<string>(periods);
  const cut = usePeriodCutContext();
  return (
    <select
      className="g-select"
      aria-label={label}
      title={GADGET_PERIOD_TITLES[value]}
      value={allowed.has(value) ? value : periods[0]}
      onChange={(e) => {
        const next = e.target.value as PeriodPreset;
        if (allowed.has(next)) onChange(next);
      }}
    >
      {periods.map((id) => (
        <option key={id} value={id}>
          {periodOptionLabel(id, cut)}
        </option>
      ))}
    </select>
  );
}
