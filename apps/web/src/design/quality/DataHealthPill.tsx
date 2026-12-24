import { Pill } from '../primitives/Pill';
import { fmtSiteDateTime, fmtSiteTime } from '@/shared/lib/time';

/** "No data" for over 15 minutes: since when, and the cause in words (from the API, owner answer 4). */
export interface NoDataState {
  since: string;
  message: string;
  /** Nothing in the last 30 days: no time is quoted. */
  overLookback?: boolean;
}

export interface DataHealthState {
  /** True while too little history exists to judge (new install): "Collecting data", not a percentage. */
  collecting?: boolean | undefined;
  /** Set when nothing has been received for over 15 minutes: "No data received since <time>". */
  noData?: NoDataState | undefined;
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

/** "No data received since 14:05" (site time; with the date when it is more than a day ago). */
export function noDataText(n: NoDataState, now = Date.now()): string {
  if (n.overLookback) return 'No data received in the last 30 days';
  const ms = Date.parse(n.since);
  const when = Number.isFinite(ms)
    ? now - ms > 86_400_000
      ? fmtSiteDateTime(ms)
      : fmtSiteTime(ms)
    : '';
  return when ? `No data received since ${when}` : 'No data received';
}

/**
 * The words for data health: "Collecting data", "No data received since <time>", a rounded percentage, or "unknown"
 * (no answer yet). A setup or connection state is never worded as "communication lost".
 */
export function dataHealthText(
  ratio: number | null | undefined,
  state: DataHealthState | boolean = {},
): string {
  const s: DataHealthState = typeof state === 'boolean' ? { collecting: state } : state;
  const unmeasured = ratio === null || ratio === undefined;
  // "No data" wins over a percentage: a working site that stopped has a (lowered) percentage but nothing new for 15 min.
  if (s.noData) return noDataText(s.noData);
  if (unmeasured && s.collecting) return 'Collecting data';
  const tone = dataHealthTone(ratio);
  return tone === 'nd' ? 'unknown' : `${Math.round((ratio as number) * 100)}%`;
}

/**
 * The state words for a screen-reader live region. They change only when the state changes (collecting, no data
 * and its cause, unknown, good, reduced, low), never with every percentage or with the time, so the region does not
 * chatter on each refresh.
 */
export function dataHealthStateWord(
  ratio: number | null | undefined,
  state: DataHealthState = {},
): string {
  const unmeasured = ratio === null || ratio === undefined;
  if (state.noData) return `no data, ${state.noData.message}`;
  if (unmeasured && state.collecting) return 'collecting data';
  const tone = dataHealthTone(ratio);
  return { nd: 'unknown', ok: 'good', warn: 'reduced', bad: 'low' }[tone];
}

export function DataHealthPill({ ratio, collecting, noData }: DataHealthPillProps) {
  const tone = dataHealthTone(ratio);
  const title = noData
    ? `${noData.message}. Share of expected readings that arrived with good quality`
    : 'Share of expected readings that arrived with good quality';
  return (
    <Pill tone={tone} shape title={title}>
      Data health <b>{dataHealthText(ratio, { collecting, noData })}</b>
    </Pill>
  );
}
