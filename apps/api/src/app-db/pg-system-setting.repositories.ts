import { AppDbService } from './app-db.service';
import {
  assertSettingValue,
  SystemSettingRecord,
  SystemSettingRepository,
} from './system-setting.repositories';

interface Row {
  key: string;
  value: unknown;
  updated_by: string | null;
  updated_at: Date;
}
const COLS = 'key, value, updated_by, updated_at';
const toRecord = (r: Row): SystemSettingRecord => ({
  key: r.key,
  value: r.value,
  updatedBy: r.updated_by,
  updatedAt: r.updated_at,
});
const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === '23505';

/** PostgreSQL system settings. UPDATE-then-INSERT in a transaction (no ON CONFLICT, T-SQL mirrors it). */
export class PgSystemSettingRepository extends SystemSettingRepository {
  constructor(private readonly db: AppDbService) {
    super();
  }

  async get(key: string): Promise<SystemSettingRecord | undefined> {
    const rows = await this.db.query<Row>(`SELECT ${COLS} FROM system_setting WHERE key = $1`, [
      key,
    ]);
    return rows[0] ? toRecord(rows[0]) : undefined;
  }

  async list(): Promise<SystemSettingRecord[]> {
    const rows = await this.db.query<Row>(`SELECT ${COLS} FROM system_setting ORDER BY key`);
    return rows.map(toRecord);
  }

  async put(key: string, value: unknown, actorId: string | null): Promise<SystemSettingRecord> {
    assertSettingValue(value);
    const text = JSON.stringify(value);
    const write = () =>
      this.db.transaction(async (tx) => {
        const n = await tx.execute(
          'UPDATE system_setting SET value = $2, updated_by = $3, updated_at = now() WHERE key = $1',
          [key, text, actorId],
        );
        if (n === 0) {
          await tx.execute(
            'INSERT INTO system_setting (key, value, updated_by) VALUES ($1, $2, $3)',
            [key, text, actorId],
          );
        }
      });
    try {
      await write();
    } catch (err) {
      // A concurrent first insert of the same key: the row exists now, so the UPDATE path wins.
      if (!isUniqueViolation(err)) throw err;
      await write();
    }
    return (await this.get(key)) as SystemSettingRecord;
  }

  async putMany(
    entries: ReadonlyArray<{ key: string; value: unknown }>,
    actorId: string | null,
  ): Promise<void> {
    for (const e of entries) assertSettingValue(e.value);
    const write = () =>
      this.db.transaction(async (tx) => {
        for (const e of entries) {
          const text = JSON.stringify(e.value);
          const n = await tx.execute(
            'UPDATE system_setting SET value = $2, updated_by = $3, updated_at = now() WHERE key = $1',
            [e.key, text, actorId],
          );
          if (n === 0) {
            await tx.execute(
              'INSERT INTO system_setting (key, value, updated_by) VALUES ($1, $2, $3)',
              [e.key, text, actorId],
            );
          }
        }
      });
    try {
      await write();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await write();
    }
  }
}
