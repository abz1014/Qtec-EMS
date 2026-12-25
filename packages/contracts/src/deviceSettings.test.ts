import { describe, expect, it } from "vitest";
import {
  DEVICE_SETTING_FIELDS,
  DEVICE_SETTING_KEYS,
  DEVICE_SETTING_MAX,
  DeviceSettingsSchema,
  DeviceSettingsUpdateSchema,
  emptyDeviceSettings,
} from "./deviceSettings";

describe("device settings contract", () => {
  it("maps every stored key to one DTO field", () => {
    expect(Object.keys(DEVICE_SETTING_FIELDS).sort()).toEqual([...DEVICE_SETTING_KEYS].sort());
    expect(new Set(Object.values(DEVICE_SETTING_FIELDS)).size).toBe(DEVICE_SETTING_KEYS.length);
  });

  it("accepts numbers, null and omitted keys in an update", () => {
    expect(DeviceSettingsUpdateSchema.safeParse({ ratedCurrentA: 400 }).success).toBe(true);
    expect(DeviceSettingsUpdateSchema.safeParse({ ratedKva: null, nominalVoltageV: 230.5 }).success).toBe(true);
  });

  it("rejects empty bodies, unknown keys, zero, negatives, strings and NaN", () => {
    for (const bad of [
      {},
      { ratedCurrentA: 0 },
      { ratedCurrentA: -5 },
      { ratedCurrentA: "400" },
      { ratedCurrentA: Number.NaN },
      { ratedKva: 1e9 },
      { other: 1 },
      { ratedCurrentA: 5, other: 1 },
      { ratedCurrentA: undefined },
    ]) {
      expect(DeviceSettingsUpdateSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("wiring accepts 3, 4 and null; rejects other numbers and strings", () => {
    for (const ok of [3, 4, null]) {
      expect(DeviceSettingsUpdateSchema.safeParse({ wiring: ok }).success).toBe(true);
    }
    for (const bad of [0, 2, 5, "3", 3.5]) {
      expect(DeviceSettingsUpdateSchema.safeParse({ wiring: bad }).success).toBe(false);
    }
    expect(DeviceSettingsSchema.safeParse({ ...emptyDeviceSettings("m"), wiring: 3 }).success).toBe(true);
    expect(DeviceSettingsSchema.safeParse({ ...emptyDeviceSettings("m"), wiring: 5 }).success).toBe(false);
  });

  it("wiringSupported is optional and boolean (false on SQL Server)", () => {
    const base = emptyDeviceSettings("m");
    expect(DeviceSettingsSchema.safeParse(base).success).toBe(true);
    expect(DeviceSettingsSchema.safeParse({ ...base, wiringSupported: false }).success).toBe(true);
    expect(DeviceSettingsSchema.safeParse({ ...base, wiringSupported: "no" }).success).toBe(false);
  });

  it("Max kW, CT primary and line voltage: positive numbers within bounds or null", () => {
    for (const key of ["maxKw", "ctPrimaryA", "lineVoltageV"] as const) {
      const max = DEVICE_SETTING_MAX[key];
      for (const ok of [null, 0.5, max]) {
        expect(DeviceSettingsUpdateSchema.safeParse({ [key]: ok }).success).toBe(true);
      }
      for (const bad of [0, -1, max + 1, "400", Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(DeviceSettingsUpdateSchema.safeParse({ [key]: bad }).success).toBe(false);
      }
    }
  });

  it("the empty DTO carries the default limit", () => {
    expect(emptyDeviceSettings("m")).toMatchObject({
      maxKw: null,
      effectiveMaxKw: 5000,
      maxKwSource: "default",
    });
  });

  it("the empty DTO is valid", () => {
    expect(DeviceSettingsSchema.safeParse(emptyDeviceSettings("mtr-1")).success).toBe(true);
  });
});
