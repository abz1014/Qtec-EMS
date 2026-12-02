import { AnimatedNumber } from '@/shared/ui';
import type { Formatted } from '@/shared/lib/format';
import { QualityBadge } from '@/shared/ui';
import { balanceTone, type PhaseBalance, type PhaseRow } from './model';

const PHASE_BG: Record<string, string> = {
  a: 'bg-ph-a',
  b: 'bg-ph-b',
  c: 'bg-ph-c',
};

export interface PhaseBarsProps {
  /** Accessible name of the group, e.g. "Line-to-neutral voltage". */
  label: string;
  balance: PhaseBalance;
  format: (v: number | null) => Formatted;
  /** Unbalance thresholds in percent: warn, bad. */
  thresholds: [number, number];
  /** Shown instead of values when the meter is offline. */
  offline?: boolean;
}

const TONE_CLASS = { good: 'text-good', warn: 'text-warn', bad: 'text-bad' } as const;
const TONE_GLYPH = { good: '●', warn: '▲', bad: '■' } as const;
const TONE_TEXT = { good: 'balanced', warn: 'check balance', bad: 'unbalanced' } as const;

function signed(p: number): string {
  return `${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(1)}%`;
}

/** Three bars, one per phase, with the mean marked and each phase's deviation from it. */
export function PhaseBars({ label, balance, format, thresholds, offline }: PhaseBarsProps) {
  const tone = offline ? null : balanceTone(balance.unbalancePct, thresholds[0], thresholds[1]);
  return (
    <div role="group" aria-label={label}>
      <ul className="space-y-2.5">
        {balance.rows.map((r, i) => (
          <PhaseLine
            key={r.key}
            index={i}
            row={r}
            balance={balance}
            format={format}
            offline={offline}
          />
        ))}
      </ul>
      <p className="mt-3 flex items-center gap-1.5 text-xs text-dim">
        {tone && balance.unbalancePct !== null ? (
          <>
            <span className={TONE_CLASS[tone]} aria-hidden="true">
              {TONE_GLYPH[tone]}
            </span>
            <span>
              Phase imbalance{' '}
              <span className="num font-semibold text-ink">{balance.unbalancePct.toFixed(1)}%</span>
              , {TONE_TEXT[tone]}
            </span>
          </>
        ) : (
          <span>Phase imbalance unavailable</span>
        )}
      </p>
    </div>
  );
}

function PhaseLine({
  index,
  row,
  balance,
  format,
  offline,
}: {
  index: number;
  row: PhaseRow;
  balance: PhaseBalance;
  format: (v: number | null) => Formatted;
  offline?: boolean;
}) {
  const phase = ['a', 'b', 'c'][index] ?? '';
  const ok = !offline && row.value !== null;
  const max = balance.max && balance.max > 0 ? balance.max : null;
  const width = ok && max ? Math.min(100, (Math.abs(row.value as number) / max) * 100) : 0;
  const meanAt =
    max && balance.mean !== null ? Math.min(100, (Math.abs(balance.mean) / max) * 100) : null;
  return (
    <li className="grid grid-cols-[3rem_1fr_auto] items-center gap-x-3">
      <span className="flex items-center gap-1.5 text-xs font-medium text-dim">
        <span
          className={`h-2 w-2 rounded-full ${PHASE_BG[phase] ?? 'bg-dim'}`}
          aria-hidden="true"
        />
        {row.label}
      </span>
      <div className="relative h-2.5 rounded-full bg-raised/70" aria-hidden="true">
        <div
          className={`h-full rounded-full transition-[width] duration-500 ease-out ${PHASE_BG[phase] ?? 'bg-dim'}`}
          style={{ width: `${width}%`, opacity: 0.9 }}
        />
        {ok && meanAt !== null && (
          <div
            className="absolute -top-1 bottom-[-4px] w-px bg-ink/60"
            style={{ left: `${meanAt}%` }}
          />
        )}
      </div>
      <span className="flex min-w-[8.5rem] items-baseline justify-end gap-2 text-right">
        {ok ? (
          <>
            <AnimatedNumber
              value={row.value}
              format={format}
              className="num text-base font-semibold"
              unitClassName="text-xs text-dim"
            />
            <span className="w-12 text-[11px] text-faint">
              {row.devPct !== null ? signed(row.devPct) : ''}
            </span>
          </>
        ) : (
          <>
            <span className="num text-base font-semibold text-faint" aria-label="no value">
              —
            </span>
            {!offline && <QualityBadge quality={row.quality} />}
          </>
        )}
      </span>
    </li>
  );
}
