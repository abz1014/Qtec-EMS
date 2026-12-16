import { Pill } from '../primitives/Pill';

export interface DataHealthPillProps {
  /** Share of expected readings that arrived with good quality, 0..1. null = unknown. */
  ratio: number | null | undefined;
  /** True while too little history exists to judge (new install): shows "Collecting data", not a percentage. */
  collecting?: boolean;
}

/** The words for data health: "Collecting data", a rounded percentage, or "unknown" (null, no reading yet). */
export function dataHealthText(ratio: number | null | undefined, collecting?: boolean): string {
  if (collecting && (ratio === null || ratio === undefined)) return 'Collecting data';
  const tone = dataHealthTone(ratio);
  return tone === 'nd' ? 'unknown' : `${Math.round((ratio as number) * 100)}%`;
}

export function dataHealthTone(ratio: number | null | undefined) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return 'nd' as const;
  if (ratio >= 0.97) return 'ok' as const;
  if (ratio >= 0.8) return 'warn' as const;
  return 'bad' as const;
}

export function DataHealthPill({ ratio, collecting }: DataHealthPillProps) {
  const tone = dataHealthTone(ratio);
  return (
    <Pill tone={tone} shape title="Share of expected readings that arrived with good quality">
      Data health <b>{dataHealthText(ratio, collecting)}</b>
    </Pill>
  );
}
