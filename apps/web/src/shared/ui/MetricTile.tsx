import { AnimatedNumber } from './AnimatedNumber';
import { QualityBadge } from './QualityBadge';
import type { Formatted } from '../lib/format';
import { isDisplayable, qualityInfo } from '../lib/quality';

export interface MetricTileProps {
  label: string;
  value: number | null | undefined;
  quality?: number | null;
  /** Formatter such as fmtKw / fmtVolts. */
  format: (v: number | null) => Formatted;
  size?: 'sm' | 'md' | 'lg';
  /** Force the value to be treated as unavailable (e.g. meter offline). */
  unavailableReason?: string;
  className?: string;
}

const SIZE = { sm: 'text-xl', md: 'text-3xl', lg: 'text-6xl' } as const;

/**
 * Label + animated value + unit + quality badge. A bad/missing value is rendered as an em dash
 * with the reason, never as 0.
 */
export function MetricTile({
  label,
  value,
  quality = 0,
  format,
  size = 'md',
  unavailableReason,
  className = '',
}: MetricTileProps) {
  const ok = !unavailableReason && isDisplayable(quality, value ?? null);
  const unit = format(null).unit;
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="label">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1 whitespace-nowrap">
        {ok ? (
          <AnimatedNumber
            value={value as number}
            format={format}
            className={`num ${SIZE[size]} font-semibold ${quality === 1 ? 'text-dim' : 'text-ink'}`}
            unitClassName="text-xs font-medium text-dim"
          />
        ) : (
          <>
            <span className={`num ${SIZE[size]} font-semibold text-faint`} aria-label="no value">
              —
            </span>
            {unit && <span className="text-xs font-medium text-faint">{unit}</span>}
          </>
        )}
      </div>
      {ok ? (
        <QualityBadge quality={quality} />
      ) : (
        <span className="mt-1 inline-block text-[11px] text-faint">
          {unavailableReason ?? qualityInfo(quality).reason}
        </span>
      )}
    </div>
  );
}
