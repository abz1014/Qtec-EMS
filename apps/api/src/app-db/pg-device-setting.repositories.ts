import { DeviceSettingKey } from '@qtech-ems/contracts';
import { AppDbService } from './app-db.service';
import {
  changeEntries,
  DeviceSettingChanges,
  DeviceSettingRecord,
  DeviceSettingRepository,
} from './device-setting.repositories';

interface Row {
  device_id: string;
  key: string;
  value: { v: number };
  updated_by: string | null;
  updated_at: Date;
}
const COLS = 'device_id, key, value, updated_by, updated_at';
const toRecord = (r: Row): DeviceSettingRecord => ({
  deviceId: r.device_id,
  key: r.key as DeviceSettingKey,
  value: Number(r.value.v),
  updatedBy: r.updated_by,
  updatedAt: r.updated_at,
});
const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === '23505';

/** PostgreSQL device settings. UPDATE-then-INSERT per key in one transaction (no ON CONFLICT, T-SQL mirrors it). */
export class PgDeviceSettingRepository extends DeviceSettingRepository {
  constructor(private readonly db: AppDbService) {
    super();
  }

  async list(deviceId: string): Promise<DeviceSettingRecord[]> {
    const rows = await this.db.query<Row>(
      `SELECT ${COLS} FROM device_setting WHERE device_id = $1 ORDER BY key`,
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
            await tx.execute('DELETE FROM device_setting WHERE device_id = $1 AND key = $2', [
              deviceId,
              key,
            ]);
            continue;
          }
          const text = JSON.stringify({ v: value });
          const n = await tx.execute(
            `UPDATE device_setting SET value = $3, updated_by = $4, updated_at = now()
              WHERE device_id = $1 AND key = $2`,
            [deviceId, key, text, actorId],
          );
          if (n === 0) {
            await tx.execute(
              'INSERT INTO device_setting (device_id, key, value, updated_by) VALUES ($1, $2, $3, $4)',
              [deviceId, key, text, actorId],
            );
          }
        }
      });
    try {
      await write();
    } catch (err) {
      // A concurrent first insert of the same key: the row exists now, so the UPDATE path wins.
      if (!isUniqueViolation(err)) throw err;
      await write();
    }
    return this.list(deviceId);
  }
}
