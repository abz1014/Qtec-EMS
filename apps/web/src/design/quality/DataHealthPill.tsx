import { Pill } from '../primitives/Pill';

export interface DataHealthState {
  /** True while too little history exists to judge (new install): "Collecting data", not a percentage. */
  collecting?: boolean | undefined;
}

export interface DataHealthPillProps extends DataHealthState {
  /** Share of expected readings that arrived with good quality, 0..1. null = unknown. */
  ratio: number | null | undefined;
}

export function dataHealthTone(ratio: number | null | undefined) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return 'nd' as const;
  if (ratio >= 0.97) return 'ok' as const;
  if (ratio >= 0.8) return 'warn' as const;
  return 'bad' as const;
}

/** The words for data health: "Collecting data", a rounded percentage, or "unknown" (no answer yet). */
export function dataHealthText(
  ratio: number | null | undefined,
  state: DataHealthState | boolean = {},
): string {
  const s: DataHealthState = typeof state === 'boolean' ? { collecting: state } : state;
  const unmeasured = ratio === null || ratio === undefined;
  if (unmeasured && s.collecting) return 'Collecting data';
  const tone = dataHealthTone(ratio);
  return tone === 'nd' ? 'unknown' : `${Math.round((ratio as number) * 100)}%`;
}

/**
 * The state words for a screen-reader live region. They change only when the state changes (collecting,
 * unknown, good, reduced, low), never with every percentage, so the region does not chatter on each refresh.
 */
export function dataHealthStateWord(
  ratio: number | null | undefined,
  state: DataHealthState = {},
): string {
  const unmeasured = ratio === null || ratio === undefined;
  if (unmeasured && state.collecting) return 'collecting data';
  const tone = dataHealthTone(ratio);
  return { nd: 'unknown', ok: 'good', warn: 'reduced', bad: 'low' }[tone];
}

export function DataHealthPill({ ratio, collecting }: DataHealthPillProps) {
  const tone = dataHealthTone(ratio);
  return (
    <Pill tone={tone} shape title="Share of expected readings that arrived with good quality">
      Data health <b>{dataHealthText(ratio, { collecting })}</b>
    </Pill>
  );
}
