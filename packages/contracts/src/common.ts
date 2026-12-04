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
 * Alarm write queue counters since start. `queued` jobs wait (at most one per alarm plus value refreshes),
 * `coalesced` state changes were merged into a waiting job, `dropped` intermediate writes gave way at the
 * safety limit (a pick-up never does), `deadLetters` writes were given up (retries used up or a permanent error).
 */
export interface AlarmWriteStats {
  queued: number;
  coalesced: number;
  dropped: number;
  deadLetters: number;
}
