/** 0 good, 1 stale, 2 comm fail, 3 bad value, 4 config error. */
export type Quality = 0 | 1 | 2 | 3 | 4;

export interface ApiErrorBody {
  statusCode: number;
  error: string;
  message: string;
  /** Structured extras: `{issues}` on 422 hierarchy validation, `{currentRevision}` on 409. */
  details?: unknown;
}

/** GET /api/v1/health */
export interface Health {
  status: string;
  db: string;
  live: "up" | "down";
  version: string;
  /** Alarm engine write-behind queue (absent when the engine is not running). */
  alarmWrites?: AlarmWriteStats;
}

/**
 * Alarm write queue counters since start. `queued` jobs wait (one per alarm id, i.e. per episode, plus value
 * refreshes and incident writes), `coalesced` state changes were merged into a waiting job, `extremesMerged` new
 * peaks did not get a history row of their own (inside the deadband, or past the per-job limit: the last waiting row
 * is overwritten with the newest peak), `dropped` writes were
 * lost at the absolute queue ceiling (a closed-episode job evicted, or a new job refused), `deadLetters` writes were
 * given up (retries used up or a permanent error).
 */
export interface AlarmWriteStats {
  queued: number;
  coalesced: number;
  extremesMerged: number;
  dropped: number;
  deadLetters: number;
}
