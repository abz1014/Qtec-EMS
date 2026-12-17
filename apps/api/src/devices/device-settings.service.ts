import { Injectable } from '@nestjs/common';
import {
  DEVICE_SETTING_FIELDS,
  DEVICE_SETTING_KEYS,
  DeviceSettings,
  DeviceSettingsUpdate,
  emptyDeviceSettings,
} from '@qtech-ems/contracts';
import {
  DeviceSettingChanges,
  DeviceSettingRecord,
  DeviceSettingRepository,
} from '../app-db/device-setting.repositories';
import { DevicesService } from './devices.service';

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
    return toDeviceSettings(deviceId, await this.repo.list(deviceId));
  }

  async update(
    deviceId: string,
    update: DeviceSettingsUpdate,
    actorId: string | null,
  ): Promise<DeviceSettings> {
    await this.devices.get(deviceId);
    const rows = await this.repo.apply(deviceId, toChanges(update), actorId);
    return toDeviceSettings(deviceId, rows);
  }
}
