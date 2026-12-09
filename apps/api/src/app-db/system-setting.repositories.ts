/** One row of `app.system_setting`. `value` is a JSON object or array (the table rejects bare scalars). */
export interface SystemSettingRecord {
  key: string;
  value: unknown;
  updatedBy: string | null;
  updatedAt: Date;
}

/**
 * Global (not per-site) settings store, AD-B12. Raw storage only: validation, defaults and the
 * `{ v: ... }` wrapping of scalars live in SystemSettingsService.
 */
export abstract class SystemSettingRepository {
  /** The stored row, or undefined when the key was never written. */
  abstract get(key: string): Promise<SystemSettingRecord | undefined>;
  /** Insert or overwrite (last write wins). Throws TypeError unless value is an object or array. */
  abstract put(key: string, value: unknown, actorId: string | null): Promise<SystemSettingRecord>;
  /**
   * Insert or overwrite several keys in ONE transaction: all are stored or none (a failure on any key rolls the
   * others back). Throws TypeError, before anything is written, unless every value is an object or array.
   */
  abstract putMany(
    entries: ReadonlyArray<{ key: string; value: unknown }>,
    actorId: string | null,
  ): Promise<void>;
  abstract list(): Promise<SystemSettingRecord[]>;
}

export function assertSettingValue(value: unknown): void {
  if (value === null || typeof value !== 'object') {
    throw new TypeError('system setting value must be a JSON object or array, e.g. { v: 730 }');
  }
}
