import { qualityInfo, type Tone } from '../lib/quality';

const TONE: Record<Tone, string> = {
  good: 'text-good border-good/40 bg-good/10',
  warn: 'text-warn border-warn/40 bg-warn/10',
  bad: 'text-bad border-bad/40 bg-bad/10',
  info: 'text-info border-info/40 bg-info/10',
};

export interface QualityBadgeProps {
  /** 0 good, 1 stale, 2 comm fail, 3 bad value, 4 config error */
  quality: number | null | undefined;
  /** Render nothing for good quality (default true) to keep tiles quiet. */
  hideGood?: boolean;
  className?: string;
}

/** Quality is shown as glyph + text + colour, never colour alone. */
export function QualityBadge({ quality, hideGood = true, className = '' }: QualityBadgeProps) {
  const q = qualityInfo(quality);
  if (hideGood && q.code === 0) return null;
  return (
    <span
      title={q.reason}
      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-px text-[11px] font-medium leading-4 ${TONE[q.tone]} ${className}`}
    >
      <span aria-hidden="true">{q.glyph}</span>
      <span>{q.label}</span>
      <span className="sr-only">: {q.reason}</span>
    </span>
  );
}
