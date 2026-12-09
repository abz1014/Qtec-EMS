import { json, MssqlAppDb } from './mssql-app-db';
import {
  assertSettingValue,
  SystemSettingRecord,
  SystemSettingRepository,
} from './system-setting.repositories';

interface Row {
  key: string;
  value: string;
  updated_by: string | null;
  updated_at: Date;
}
const COLS = '[key], value, updated_by, updated_at';
const toRecord = (r: Row): SystemSettingRecord => ({
  key: r.key,
  value: JSON.parse(r.value) as unknown,
  updatedBy: r.updated_by,
  updatedAt: r.updated_at,
});
const isUniqueViolation = (err: unknown): boolean => {
  const n = (err as { number?: number }).number;
  return n === 2627 || n === 2601;
};

/** SQL Server system settings; value is nvarchar(max) guarded by ISJSON. Same shape as the PG repository. */
export class MssqlSystemSettingRepository extends SystemSettingRepository {
  constructor(private readonly db: MssqlAppDb) {
    super();
  }

  async get(key: string): Promise<SystemSettingRecord | undefined> {
    const rows = await this.db.query<Row>(
      `SELECT ${COLS} FROM app.system_setting WHERE [key] = @p1`,
      [key],
    );
    return rows[0] ? toRecord(rows[0]) : undefined;
  }

  async list(): Promise<SystemSettingRecord[]> {
    const rows = await this.db.query<Row>(`SELECT ${COLS} FROM app.system_setting ORDER BY [key]`);
    return rows.map(toRecord);
  }

  async put(key: string, value: unknown, actorId: string | null): Promise<SystemSettingRecord> {
    assertSettingValue(value);
    const text = json(value);
    const write = () =>
      this.db.transaction(async (tx) => {
        const n = await tx.execute(
          `UPDATE app.system_setting SET value = @p2, updated_by = @p3, updated_at = SYSUTCDATETIME()
            WHERE [key] = @p1`,
          [key, text, actorId],
        );
        if (n === 0) {
          await tx.execute(
            'INSERT INTO app.system_setting ([key], value, updated_by) VALUES (@p1, @p2, @p3)',
            [key, text, actorId],
          );
        }
      });
    try {
      await write();
    } catch (err) {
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
          const text = json(e.value);
          const n = await tx.execute(
            `UPDATE app.system_setting SET value = @p2, updated_by = @p3, updated_at = SYSUTCDATETIME()
              WHERE [key] = @p1`,
            [e.key, text, actorId],
          );
          if (n === 0) {
            await tx.execute(
              'INSERT INTO app.system_setting ([key], value, updated_by) VALUES (@p1, @p2, @p3)',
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
