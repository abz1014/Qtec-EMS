/**
 * Per-device settings (plan rev 3 M4, task B3.2): the nameplate values the device page needs for the
 * "% load" figures. Stored in `app.device_setting` (one row per device and key); `GET/PUT
 * /devices/:id/settings` (write needs `devices.settings.write`, audited `device_settings_update`).
 *
 * A null value means "not set". The UI shows % load only when the matching setting is present:
 *   % load per phase = phase current / `ratedCurrentA`;  apparent power % = kVA / `ratedKva`.
 */
import { z } from "zod";

export const DEVICE_SETTING_KEYS = [
  "rated_current_a",
  "nominal_voltage_v",
  "rated_kva",
] as const;
export type DeviceSettingKey = (typeof DEVICE_SETTING_KEYS)[number];

/** DTO property for each stored key. */
export const DEVICE_SETTING_FIELDS = {
  rated_current_a: "ratedCurrentA",
  nominal_voltage_v: "nominalVoltageV",
  rated_kva: "ratedKva",
} as const satisfies Record<DeviceSettingKey, string>;

/** Upper bounds guard against typos (a 100 MVA ceiling, 1 MV, 1 MA). */
export const DEVICE_SETTING_MAX = {
  ratedCurrentA: 1_000_000,
  nominalVoltageV: 1_000_000,
  ratedKva: 100_000,
} as const;

const positive = (max: number) =>
  /* @__PURE__ */ z.number().finite().positive().max(max);

/**
 * Body of PUT /devices/:id/retirement (C-4, OD-05): the instant a RETIRED meter was retired (ISO with offset, the
 * meter counts in totals only before it), or null to clear it (the meter is then "retired with no known date" and
 * never counted). 409 when the meter is not retired.
 */
export const DeviceRetirementUpdateSchema = /* @__PURE__ */ z.object({
  retiredAt: /* @__PURE__ */ z.string().datetime({ offset: true }).nullable(),
});
export type DeviceRetirementUpdate = z.infer<typeof DeviceRetirementUpdateSchema>;

/** Response of GET and PUT /devices/:id/settings. */
export const DeviceSettingsSchema = /* @__PURE__ */ z.object({
  deviceId: /* @__PURE__ */ z.string(),
  /** Rated (nameplate) current per phase in A, null = not set. */
  ratedCurrentA: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.ratedCurrentA).nullable(),
  /** Nominal line-to-neutral or line-to-line voltage in V as the user chooses to enter it, null = not set. */
  nominalVoltageV: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.nominalVoltageV).nullable(),
  /** Rated apparent power in kVA, null = not set. */
  ratedKva: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.ratedKva).nullable(),
  /** Latest change over the three values, null when none was ever saved. */
  updatedAt: /* @__PURE__ */ z.string().nullable(),
  /** Id of the user who made the newest change (not a display name), null when none was saved. */
  updatedBy: /* @__PURE__ */ z.string().nullable(),
});
export type DeviceSettings = z.infer<typeof DeviceSettingsSchema>;

/**
 * Body of PUT /devices/:id/settings. Omitted keys stay as they are, `null` clears one, a positive number
 * sets it. At least one key is required; unknown keys are rejected.
 */
export const DeviceSettingsUpdateSchema = /* @__PURE__ */ z
  .object({
    ratedCurrentA: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.ratedCurrentA).nullable().optional(),
    nominalVoltageV: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.nominalVoltageV).nullable().optional(),
    ratedKva: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.ratedKva).nullable().optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), "at least one setting is required");
export type DeviceSettingsUpdate = z.infer<typeof DeviceSettingsUpdateSchema>;

/** The all-null DTO of a device that never had a setting saved. */
export function emptyDeviceSettings(deviceId: string): DeviceSettings {
  return {
    deviceId,
    ratedCurrentA: null,
    nominalVoltageV: null,
    ratedKva: null,
    updatedAt: null,
    updatedBy: null,
  };
}
