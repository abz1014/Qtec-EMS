import { Pill } from '../primitives/Pill';

export interface DataHealthPillProps {
  /** Share of expected readings that arrived with good quality, 0..1. null = unknown. */
  ratio: number | null | undefined;
}

export function dataHealthTone(ratio: number | null | undefined) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return 'nd' as const;
  if (ratio >= 0.97) return 'ok' as const;
  if (ratio >= 0.8) return 'warn' as const;
  return 'bad' as const;
}

export function DataHealthPill({ ratio }: DataHealthPillProps) {
  const tone = dataHealthTone(ratio);
  const pct = tone === 'nd' ? null : Math.round((ratio as number) * 100);
  return (
    <Pill tone={tone} shape title="Share of expected readings that arrived with good quality">
      Data health <b>{pct === null ? 'unknown' : `${pct}%`}</b>
    </Pill>
  );
}
