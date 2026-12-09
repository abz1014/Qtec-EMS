import { AppDbService } from './app-db.service';
import { PASSWORD_HISTORY_KEEP, SecurityRepository } from './security.repositories';

/** PostgreSQL password history and login-failure store. */
export class PgSecurityRepository extends SecurityRepository {
  constructor(private readonly db: AppDbService) {
    super();
  }

  async probeLoginAttempts(): Promise<void> {
    await this.db.query('SELECT 1 FROM login_attempt WHERE false');
  }

  async listLoginFailures(key: string, since: Date): Promise<Date[]> {
    const rows = await this.db.query<{ attempted_at: Date }>(
      'SELECT attempted_at FROM login_attempt WHERE key = $1 AND attempted_at >= $2 ORDER BY attempted_at, id',
      [key, since],
    );
    return rows.map((r) => r.attempted_at);
  }

  async addLoginFailure(key: string, at: Date): Promise<void> {
    await this.db.execute('INSERT INTO login_attempt (key, attempted_at) VALUES ($1, $2)', [
      key,
      at,
    ]);
  }

  async clearLoginFailures(key: string): Promise<void> {
    await this.db.execute('DELETE FROM login_attempt WHERE key = $1', [key]);
  }

  purgeLoginFailures(before: Date): Promise<number> {
    return this.db.execute('DELETE FROM login_attempt WHERE attempted_at < $1', [before]);
  }

  async addPasswordHash(userId: string, passwordHash: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute('INSERT INTO password_history (user_id, password_hash) VALUES ($1, $2)', [
        userId,
        passwordHash,
      ]);
      await tx.execute(
        `DELETE FROM password_history WHERE user_id = $1 AND id NOT IN
           (SELECT id FROM password_history WHERE user_id = $1 ORDER BY id DESC LIMIT ${PASSWORD_HISTORY_KEEP})`,
        [userId],
      );
    });
  }

  async recentPasswordHashes(userId: string, limit: number): Promise<string[]> {
    const rows = await this.db.query<{ password_hash: string }>(
      'SELECT password_hash FROM password_history WHERE user_id = $1 ORDER BY id DESC LIMIT $2',
      [userId, limit],
    );
    return rows.map((r) => r.password_hash);
  }
}
