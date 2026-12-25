/**
 * Per-device settings (plan rev 3 M4, task B3.2): the nameplate values the device page needs for the
 * "% load" figures. Stored in `app.device_setting` (one row per device and key); `GET/PUT
 * /devices/:id/settings` (write needs `devices.settings.write`, audited `device_settings_update`).
 *
 * A null value means "not set". The UI shows % load only when the matching setting is present:
 *   % load per phase = phase current / `ratedCurrentA`;  apparent power % = kVA / `ratedKva`.
 */
import { z } from "zod";
import { effectiveKwLimit, KW_LIMIT_SOURCES } from "./energyGuard";

export const DEVICE_SETTING_KEYS = [
  "rated_current_a",
  "nominal_voltage_v",
  "rated_kva",
  "wiring",
  "max_kw",
  "ct_primary_a",
  "line_voltage_v",
] as const;
export type DeviceSettingKey = (typeof DEVICE_SETTING_KEYS)[number];

/** DTO property for each stored key. */
export const DEVICE_SETTING_FIELDS = {
  rated_current_a: "ratedCurrentA",
  nominal_voltage_v: "nominalVoltageV",
  rated_kva: "ratedKva",
  wiring: "wiring",
  max_kw: "maxKw",
  ct_primary_a: "ctPrimaryA",
  line_voltage_v: "lineVoltageV",
} as const satisfies Record<DeviceSettingKey, string>;

/** Upper bounds guard against typos (a 100 MVA / 100 MW ceiling, 1 MV, 1 MA). */
export const DEVICE_SETTING_MAX = {
  ratedCurrentA: 1_000_000,
  nominalVoltageV: 1_000_000,
  ratedKva: 100_000,
  maxKw: 100_000,
  ctPrimaryA: 1_000_000,
  lineVoltageV: 1_000_000,
} as const;

/**
 * Wiring of the meter (Trends T-1, owner 2026-12-17): 3 = three-wire (no neutral), 4 = four-wire. Stored like the
 * other settings as `{"v": 3}` or `{"v": 4}`. Not set = four-wire. A three-wire meter has no line-to-neutral
 * voltage and no per-phase power, so Trends hides them.
 */
export const WIRING_VALUES = [3, 4] as const;
export type Wiring = (typeof WIRING_VALUES)[number];
export const DEFAULT_WIRING: Wiring = 4;
const WiringSchema = /* @__PURE__ */ z.union([/* @__PURE__ */ z.literal(3), /* @__PURE__ */ z.literal(4)]);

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
  /** 3 = three-wire, 4 = four-wire; null = not set (treated as four-wire). */
  wiring: WiringSchema.nullable(),
  /** Present and false when the database cannot store the wiring (SQL Server); absent means it can. */
  wiringSupported: /* @__PURE__ */ z.boolean().optional(),
  /** Entered Max kW for the bad-reading guard (OD-01), null = not set. */
  maxKw: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.maxKw).nullable(),
  /** CT primary current in A, null = not set. */
  ctPrimaryA: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.ctPrimaryA).nullable(),
  /** Line-to-line voltage in V, null = not set. Not the same as `nominalVoltageV`, which may be line-to-neutral. */
  lineVoltageV: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.lineVoltageV).nullable(),
  /** The limit the guard uses, in kW (not rounded); see `effectiveKwLimit`. */
  effectiveMaxKw: /* @__PURE__ */ z.number().finite().positive(),
  /** Where `effectiveMaxKw` comes from: entered Max kW, CT and voltage, or the 5,000 kW default. */
  maxKwSource: /* @__PURE__ */ z.enum(KW_LIMIT_SOURCES),
  /** Present and false when the database cannot store the three guard settings (SQL Server). */
  guardSettingsSupported: /* @__PURE__ */ z.boolean().optional(),
  /** Latest change over all the settings, null when none was ever saved. */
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
    wiring: WiringSchema.nullable().optional(),
    maxKw: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.maxKw).nullable().optional(),
    ctPrimaryA: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.ctPrimaryA).nullable().optional(),
    lineVoltageV: /* @__PURE__ */ positive(DEVICE_SETTING_MAX.lineVoltageV).nullable().optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), "at least one setting is required");
export type DeviceSettingsUpdate = z.infer<typeof DeviceSettingsUpdateSchema>;

/** The three guard settings together with the limit they give, as the settings response carries them. */
export function withKwLimit(s: {
  maxKw: number | null;
  ctPrimaryA: number | null;
  lineVoltageV: number | null;
}) {
  const { limitKw, source } = effectiveKwLimit(s);
  return {
    maxKw: s.maxKw,
    ctPrimaryA: s.ctPrimaryA,
    lineVoltageV: s.lineVoltageV,
    effectiveMaxKw: limitKw,
    maxKwSource: source,
  };
}

/** The all-null DTO of a device that never had a setting saved. */
export function emptyDeviceSettings(deviceId: string): DeviceSettings {
  return {
    deviceId,
    ratedCurrentA: null,
    nominalVoltageV: null,
    ratedKva: null,
    wiring: null,
    ...withKwLimit({ maxKw: null, ctPrimaryA: null, lineVoltageV: null }),
    updatedAt: null,
    updatedBy: null,
  };
}
