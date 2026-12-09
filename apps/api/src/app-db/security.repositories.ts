/** Password history and persistent login-failure counts (B4.4, migration 0014). Raw storage only. */

/** Rows kept per user in password_history: the upper bound of the `password_history` setting. */
export const PASSWORD_HISTORY_KEEP = 24;

export abstract class SecurityRepository {
  /** Throws when the login_attempt table is missing or the database is down (a cheap probe, no rows read). */
  abstract probeLoginAttempts(): Promise<void>;
  /** Failed-login times of one key (the client address) at or after `since`, oldest first. */
  abstract listLoginFailures(key: string, since: Date): Promise<Date[]>;
  abstract addLoginFailure(key: string, at: Date): Promise<void>;
  /** Forgets every stored failure of the key (a successful login). */
  abstract clearLoginFailures(key: string): Promise<void>;
  /** Deletes failures older than `before`; returns the number of rows removed. */
  abstract purgeLoginFailures(before: Date): Promise<number>;

  /** Stores a password hash for the user and keeps only the newest PASSWORD_HISTORY_KEEP rows of that user. */
  abstract addPasswordHash(userId: string, passwordHash: string): Promise<void>;
  /** The newest `limit` stored hashes of the user, newest first. */
  abstract recentPasswordHashes(userId: string, limit: number): Promise<string[]>;
}
