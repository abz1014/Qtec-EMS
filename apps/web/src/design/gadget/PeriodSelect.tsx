import type { PeriodPreset } from '@qtech-ems/contracts';
import { todayWithStart, usePeriodCutContext } from './periodCut';
import { GADGET_PERIOD_LABELS, GADGET_PERIOD_TITLES } from './periodText';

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
      // The option text stays "Today": a longer text widens the box and the fidelity check holds its width. The day
      // start is in the tooltip and in the range line under the gadget title (F-1b).
      title={(value === 'today' && todayWithStart(cut)) || GADGET_PERIOD_TITLES[value]}
      value={allowed.has(value) ? value : periods[0]}
      onChange={(e) => {
        const next = e.target.value as PeriodPreset;
        if (allowed.has(next)) onChange(next);
      }}
    >
      {periods.map((id) => (
        <option key={id} value={id}>
          {GADGET_PERIOD_LABELS[id]}
        </option>
      ))}
    </select>
  );
}
