export type DotTone = 'good' | 'warn' | 'bad' | 'live' | 'idle';

const COLOR: Record<DotTone, string> = {
  good: 'text-good',
  warn: 'text-warn',
  bad: 'text-bad',
  live: 'text-live',
  idle: 'text-faint',
};

export interface StatusDotProps {
  tone: DotTone;
  pulse?: boolean;
  /** Accessible text. The dot is never the only signal: pair with visible text where possible. */
  label: string;
}

export function StatusDot({ tone, pulse, label }: StatusDotProps) {
  return (
    <span role="img" aria-label={label} title={label} className={`inline-flex ${COLOR[tone]}`}>
      <span
        className={`h-2.5 w-2.5 rounded-full bg-current ${pulse ? 'pulse-ring' : ''}`}
        aria-hidden="true"
      />
    </span>
  );
}
