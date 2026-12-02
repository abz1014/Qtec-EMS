import { isDisplayable, qualityMeta, staleText } from './quality';

export interface QualityValueProps {
  value: number | null | undefined;
  quality: number | null | undefined;
  /** Formats the number (e.g. fmtKw). Defaults to String. */
  format?: (v: number) => string;
  unit?: string;
  /** Minutes since last good reading, for the stale marker. */
  staleMinutes?: number | null;
}

/**
 * Renders a number only for quality 0 (good) or 1 (stale, with marker).
 * Every other state shows a dash and a plain-language reason; never 0.
 */
export function QualityValue({
  value,
  quality,
  format = String,
  unit,
  staleMinutes,
}: QualityValueProps) {
  if (!isDisplayable(quality, value)) {
    const m = qualityMeta(quality);
    const reason = quality === 0 || quality === 1 ? 'No reading' : m.reason;
    return (
      <span className="q-val">
        <span aria-label="no value">—</span>
        <span className="q-why">{reason}</span>
      </span>
    );
  }
  return (
    <span className="q-val">
      <span>{format(value as number)}</span>
      {unit && <span> {unit}</span>}
      {quality === 1 && (
        <span className="q-stale" title={staleText(staleMinutes)}>
          stale · {staleText(staleMinutes)}
        </span>
      )}
    </span>
  );
}
