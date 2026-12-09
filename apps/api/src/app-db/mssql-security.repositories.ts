import { MssqlAppDb } from './mssql-app-db';
import { PASSWORD_HISTORY_KEEP, SecurityRepository } from './security.repositories';

/** SQL Server password history and login-failure store. Same shape as the PostgreSQL repository. */
export class MssqlSecurityRepository extends SecurityRepository {
  constructor(private readonly db: MssqlAppDb) {
    super();
  }

  async probeLoginAttempts(): Promise<void> {
    await this.db.query('SELECT 1 AS x FROM app.login_attempt WHERE 1 = 0');
  }

  async listLoginFailures(key: string, since: Date): Promise<Date[]> {
    const rows = await this.db.query<{ attempted_at: Date }>(
      `SELECT attempted_at FROM app.login_attempt WHERE [key] = @p1 AND attempted_at >= @p2
        ORDER BY attempted_at, id`,
      [key, since],
    );
    return rows.map((r) => r.attempted_at);
  }

  async addLoginFailure(key: string, at: Date): Promise<void> {
    await this.db.execute('INSERT INTO app.login_attempt ([key], attempted_at) VALUES (@p1, @p2)', [
      key,
      at,
    ]);
  }

  async clearLoginFailures(key: string): Promise<void> {
    await this.db.execute('DELETE FROM app.login_attempt WHERE [key] = @p1', [key]);
  }

  purgeLoginFailures(before: Date): Promise<number> {
    return this.db.execute('DELETE FROM app.login_attempt WHERE attempted_at < @p1', [before]);
  }

  async addPasswordHash(userId: string, passwordHash: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(
        'INSERT INTO app.password_history (user_id, password_hash) VALUES (@p1, @p2)',
        [userId, passwordHash],
      );
      await tx.execute(
        `DELETE FROM app.password_history WHERE user_id = @p1 AND id NOT IN
           (SELECT TOP (${PASSWORD_HISTORY_KEEP}) id FROM app.password_history WHERE user_id = @p1 ORDER BY id DESC)`,
        [userId],
      );
    });
  }

  async recentPasswordHashes(userId: string, limit: number): Promise<string[]> {
    const rows = await this.db.query<{ password_hash: string }>(
      'SELECT TOP (@p2) password_hash FROM app.password_history WHERE user_id = @p1 ORDER BY id DESC',
      [userId, limit],
    );
    return rows.map((r) => r.password_hash);
  }
}
