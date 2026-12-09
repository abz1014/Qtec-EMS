/** Rows deleted by one alarm purge, per table. */
export interface AlarmPurgeCounts {
  /** `app.alarm_transition` rows older than the cut-off (cascaded rows of deleted instances are not counted). */
  transitions: number;
  /** `app.alarm` occurrences that were cleared, acknowledged and idle since the cut-off. */
  instances: number;
  /** Closed `app.incident` rows that ended before the cut-off. */
  incidents: number;
}

/** Rows per DELETE statement (AD-B12). */
export const PURGE_BATCH_SIZE = 5000;

/**
 * Retention purge of the alarm history (B2.6c, AD-B12). Every statement is a bounded batch (`batchSize`, at most
 * 5000 rows) in its own implicit transaction, repeated until a batch comes back short, so a first run on a large
 * history never holds a long lock. Idempotent: a second call with the same cut-off deletes nothing.
 *
 * Rules, with `cutoff = now - alarm_retention_days`:
 * - transitions with `time < cutoff` are deleted, whatever their instance;
 * - an instance is deleted only when it is `cleared`, acknowledged, and nothing happened to it at or after the
 *   cut-off (start, clear, acknowledgement, last pick-up, any transition); its remaining transitions cascade;
 * - an incident is deleted when it is closed (`ended_at` set) and ended before the cut-off;
 * - active instances and open incidents are never deleted.
 */
export abstract class AlarmPurgeRepository {
  abstract purge(cutoff: Date, batchSize?: number): Promise<AlarmPurgeCounts>;
}

/** Validates the batch size once, so both dialects interpolate a plain positive integer. */
export function checkBatchSize(batchSize: number): number {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > PURGE_BATCH_SIZE) {
    throw new RangeError(`purge batch size must be an integer from 1 to ${PURGE_BATCH_SIZE}`);
  }
  return batchSize;
}
