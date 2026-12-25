import { DeviceSettingKey } from '@qtech-ems/contracts';
import {
  changeEntries,
  DeviceSettingChanges,
  DeviceSettingRecord,
  DeviceSettingRepository,
} from './device-setting.repositories';
import { json, MssqlAppDb } from './mssql-app-db';

interface Row {
  device_id: string;
  key: string;
  value: string;
  updated_by: string | null;
  updated_at: Date;
}
const COLS = 'device_id, [key], value, updated_by, updated_at';
const toRecord = (r: Row): DeviceSettingRecord => ({
  deviceId: r.device_id,
  key: r.key as DeviceSettingKey,
  value: Number((JSON.parse(r.value) as { v: number }).v),
  updatedBy: r.updated_by,
  updatedAt: r.updated_at,
});
const isUniqueViolation = (err: unknown): boolean => {
  const n = (err as { number?: number }).number;
  return n === 2627 || n === 2601;
};

/** SQL Server device settings; value is nvarchar(max) guarded by ISJSON. Same shape as the PG repository. */
export class MssqlDeviceSettingRepository extends DeviceSettingRepository {
  override readonly supportsWiring = false;
  override readonly supportsGuardSettings = false;
  constructor(private readonly db: MssqlAppDb) {
    super();
  }

  async list(deviceId: string): Promise<DeviceSettingRecord[]> {
    const rows = await this.db.query<Row>(
      `SELECT ${COLS} FROM app.device_setting WHERE device_id = @p1 ORDER BY [key]`,
      [deviceId],
    );
    return rows.map(toRecord);
  }

  async apply(
    deviceId: string,
    changes: DeviceSettingChanges,
    actorId: string | null,
  ): Promise<DeviceSettingRecord[]> {
    const entries = changeEntries(changes);
    const write = () =>
      this.db.transaction(async (tx) => {
        for (const [key, value] of entries) {
          if (value === null) {
            await tx.execute(
              'DELETE FROM app.device_setting WHERE device_id = @p1 AND [key] = @p2',
              [deviceId, key],
            );
            continue;
          }
          const text = json({ v: value });
          const n = await tx.execute(
            `UPDATE app.device_setting SET value = @p3, updated_by = @p4, updated_at = SYSUTCDATETIME()
              WHERE device_id = @p1 AND [key] = @p2`,
            [deviceId, key, text, actorId],
          );
          if (n === 0) {
            await tx.execute(
              'INSERT INTO app.device_setting (device_id, [key], value, updated_by) VALUES (@p1, @p2, @p3, @p4)',
              [deviceId, key, text, actorId],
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
    return this.list(deviceId);
  }
}
