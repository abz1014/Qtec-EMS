import type { DeviceSettingKey } from '@qtech-ems/contracts';

/** One row of `app.device_setting`; `value` is the unwrapped positive number. */
export interface DeviceSettingRecord {
  deviceId: string;
  key: DeviceSettingKey;
  value: number;
  updatedBy: string | null;
  updatedAt: Date;
}

/** A change set: a positive number upserts the key, null deletes it, an absent key is left alone. */
export type DeviceSettingChanges = Partial<Record<DeviceSettingKey, number | null>>;

/**
 * Per-device settings store (plan rev 3 M4). Raw storage only: the contracts schema validates in the
 * controller, and the repository re-checks that every value is a positive finite number. Values are
 * stored as the JSON object `{"v": n}` (the SQL Server ISJSON check rejects bare scalars).
 */
export abstract class DeviceSettingRepository {
  /** False where the store has no `wiring` key (SQL Server is frozen at migration 15). */
  readonly supportsWiring: boolean = true;
  /** False where the store has no `max_kw`, `ct_primary_a` and `line_voltage_v` keys (SQL Server). */
  readonly supportsGuardSettings: boolean = true;
  /** Stored rows of one device, ordered by key; empty when nothing was ever saved. */
  abstract list(deviceId: string): Promise<DeviceSettingRecord[]>;
  /**
   * Apply all changes of one device in a single transaction (all or nothing) and return the rows after
   * the change. Throws TypeError for a value that is neither null nor a positive finite number.
   */
  abstract apply(
    deviceId: string,
    changes: DeviceSettingChanges,
    actorId: string | null,
  ): Promise<DeviceSettingRecord[]>;
}

/** Entries of a change set, validated: [key, positive number | null]. */
export function changeEntries(changes: DeviceSettingChanges): [DeviceSettingKey, number | null][] {
  const out: [DeviceSettingKey, number | null][] = [];
  for (const [key, value] of Object.entries(changes) as [DeviceSettingKey, unknown][]) {
    if (value === undefined) continue;
    if (value !== null && !(typeof value === 'number' && Number.isFinite(value) && value > 0)) {
      throw new TypeError(`device setting ${key} must be null or a positive finite number`);
    }
    out.push([key, value]);
  }
  return out;
}
