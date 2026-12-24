import { BadRequestException, Injectable } from '@nestjs/common';
import {
  DEVICE_SETTING_FIELDS,
  DEVICE_SETTING_KEYS,
  DeviceSettings,
  DeviceSettingsUpdate,
  emptyDeviceSettings,
  withKwLimit,
} from '@qtech-ems/contracts';
import {
  DeviceSettingChanges,
  DeviceSettingRecord,
  DeviceSettingRepository,
} from '../app-db/device-setting.repositories';
import { DevicesService } from './devices.service';

const GUARD_KEYS = ['max_kw', 'ct_primary_a', 'line_voltage_v'] as const;

/** Folds stored rows into the DTO; the newest row supplies updatedAt/updatedBy. */
export function toDeviceSettings(deviceId: string, rows: DeviceSettingRecord[]): DeviceSettings {
  const out = emptyDeviceSettings(deviceId);
  let latest: DeviceSettingRecord | undefined;
  for (const r of rows) {
    if (r.key === 'wiring') {
      // only 3 or 4 mean something; any other stored number (not possible past the DB check) reads as not set
      out.wiring = r.value === 3 || r.value === 4 ? r.value : null;
    } else {
      out[DEVICE_SETTING_FIELDS[r.key]] = r.value;
    }
    if (!latest || r.updatedAt > latest.updatedAt) latest = r;
  }
  Object.assign(out, withKwLimit(out));
  if (latest) {
    out.updatedAt = latest.updatedAt.toISOString();
    out.updatedBy = latest.updatedBy;
  }
  return out;
}

/** Maps the DTO-field update body to stored keys; undefined fields are left out. */
export function toChanges(update: DeviceSettingsUpdate): DeviceSettingChanges {
  const changes: DeviceSettingChanges = {};
  for (const key of DEVICE_SETTING_KEYS) {
    const v = update[DEVICE_SETTING_FIELDS[key]];
    if (v !== undefined) changes[key] = v;
  }
  return changes;
}

@Injectable()
export class DeviceSettingsService {
  constructor(
    private readonly devices: DevicesService,
    private readonly repo: DeviceSettingRepository,
  ) {}

  /** 404 for an unknown device; all-null for a device without saved settings. */
  async get(deviceId: string): Promise<DeviceSettings> {
    await this.devices.get(deviceId);
    return this.shape(toDeviceSettings(deviceId, await this.repo.list(deviceId)));
  }

  /** Marks the DTO when this database cannot store a setting, so the screen can hide the field. */
  private shape(s: DeviceSettings): DeviceSettings {
    return {
      ...s,
      ...(this.repo.supportsWiring ? {} : { wiringSupported: false }),
      ...(this.repo.supportsGuardSettings ? {} : { guardSettingsSupported: false }),
    };
  }

  async update(
    deviceId: string,
    update: DeviceSettingsUpdate,
    actorId: string | null,
  ): Promise<DeviceSettings> {
    await this.devices.get(deviceId);
    const changes = toChanges(update);
    if (!this.repo.supportsWiring && changes.wiring !== undefined) {
      // SQL Server has no wiring key: refuse the whole request clearly instead of failing in the database.
      // Clearing it (null) has nothing to clear and is dropped, so the other settings in the body still save.
      if (changes.wiring !== null) {
        throw new BadRequestException('The wiring setting is not available on SQL Server.');
      }
      delete changes.wiring;
    }
    if (!this.repo.supportsGuardSettings) {
      // Same rule as the wiring: a number is refused before anything is written, clearing is dropped.
      for (const key of GUARD_KEYS) {
        if (changes[key] === undefined) continue;
        if (changes[key] !== null) {
          throw new BadRequestException(
            'The Max kW, CT primary and line voltage settings are not available on SQL Server.',
          );
        }
        delete changes[key];
      }
    }
    if (Object.keys(changes).length === 0) return this.get(deviceId);
    const rows = await this.repo.apply(deviceId, changes, actorId);
    return this.shape(toDeviceSettings(deviceId, rows));
  }
}
