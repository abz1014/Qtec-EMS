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
}
