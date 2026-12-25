import { describe, expect, it } from "vitest";
import { CostQuerySchema, EMPTY_TARIFF, TariffDocSchema, TariffVersionInputSchema, isPeakHour, isTariffConfigured, tariffAt, type TariffDoc } from "./tariff";
import {
  SYSTEM_SETTING_DEFAULTS,
  SYSTEM_SETTING_KEYS,
  SYSTEM_SETTING_SCHEMAS,
  readSystemSetting,
} from "./system-settings";
import { WeatherLocationSchema } from "./weather";

const tariff: TariffDoc = {
  schemaVersion: 1,
  currency: "PKR",
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 45.5,
  offPeakRatePerKwh: 38.25,
  mdiRatePerKw: 1000,
  fixedChargePerMonth: 5000,
};

describe("TariffDoc", () => {
  it("accepts a full tariff and the empty default", () => {
    expect(TariffDocSchema.safeParse(tariff).success).toBe(true);
    expect(TariffDocSchema.safeParse(EMPTY_TARIFF).success).toBe(true);
  });
  it("rejects overlapping, inverted and out-of-range windows, negative rates and other currencies", () => {
    const w = (peakWindows: unknown) => TariffDocSchema.safeParse({ ...tariff, peakWindows }).success;
    expect(w([{ startHour: 18, endHour: 22 }, { startHour: 20, endHour: 23 }])).toBe(false);
    expect(w([{ startHour: 18, endHour: 22 }, { startHour: 22, endHour: 24 }])).toBe(true);
    expect(w([{ startHour: 22, endHour: 18 }])).toBe(false);
    expect(w([{ startHour: 0, endHour: 25 }])).toBe(false);
    expect(TariffDocSchema.safeParse({ ...tariff, offPeakRatePerKwh: -1 }).success).toBe(false);
    expect(TariffDocSchema.safeParse({ ...tariff, currency: "USD" }).success).toBe(false);
  });
  it("is configured only when the needed rates are set (0 is a real rate)", () => {
    expect(isTariffConfigured(null)).toBe(false);
    expect(isTariffConfigured(EMPTY_TARIFF)).toBe(false);
    expect(isTariffConfigured({ ...tariff })).toBe(true);
    expect(isTariffConfigured({ ...tariff, peakRatePerKwh: null })).toBe(false);
    expect(isTariffConfigured({ ...tariff, peakWindows: [], peakRatePerKwh: null })).toBe(true);
    expect(isTariffConfigured({ ...tariff, offPeakRatePerKwh: 0 })).toBe(true);
  });
  it("classifies peak hours, end exclusive", () => {
    expect(isPeakHour(tariff, 17)).toBe(false);
    expect(isPeakHour(tariff, 18)).toBe(true);
    expect(isPeakHour(tariff, 21)).toBe(true);
    expect(isPeakHour(tariff, 22)).toBe(false);
  });
});

describe("CostQuery", () => {
  it("defaults to a total and allows empty nodeIds (= site total meter)", () => {
    const q = CostQuerySchema.parse({ from: "2026-11-01T00:00:00+05:00", to: "2026-12-01T00:00:00+05:00" });
    expect(q.grain).toBe("total");
    expect(q.nodeIds).toBeUndefined();
  });
  it("rejects an unknown grain", () => {
    expect(CostQuerySchema.safeParse({ from: "2026-11-01", to: "2026-12-01", grain: "hour" }).success).toBe(false);
  });
});

describe("weather location", () => {
  it("checks coordinates", () => {
    expect(WeatherLocationSchema.safeParse({ name: "Lahore", latitude: 31.55, longitude: 74.34 }).success).toBe(true);
    expect(WeatherLocationSchema.safeParse({ name: "x", latitude: 91, longitude: 0 }).success).toBe(false);
    expect(WeatherLocationSchema.safeParse({ name: "x", latitude: 0, longitude: -181 }).success).toBe(false);
    expect(WeatherLocationSchema.safeParse({ name: " ", latitude: 0, longitude: 0 }).success).toBe(false);
  });
});

describe("system settings", () => {
  it("has a schema and a default that satisfies it for every key", () => {
    for (const k of SYSTEM_SETTING_KEYS) {
      expect(SYSTEM_SETTING_SCHEMAS[k], k).toBeDefined();
      expect(SYSTEM_SETTING_SCHEMAS[k].safeParse(SYSTEM_SETTING_DEFAULTS[k]).success, k).toBe(true);
    }
  });
  it("includes tariff_doc and weather_location, unset by default", () => {
    expect(SYSTEM_SETTING_KEYS).toContain("tariff_doc");
    expect(SYSTEM_SETTING_KEYS).toContain("weather_location");
    expect(SYSTEM_SETTING_DEFAULTS.weather_location).toBeNull();
    expect(isTariffConfigured(SYSTEM_SETTING_DEFAULTS.tariff_doc)).toBe(false);
  });
  it("reads the stored value when valid and the default otherwise", () => {
    expect(readSystemSetting("alarm_retention_days", undefined)).toBe(730);
    expect(readSystemSetting("alarm_retention_days", 30)).toBe(30);
    expect(readSystemSetting("alarm_retention_days", -5)).toBe(730);
    expect(readSystemSetting("tariff_doc", tariff)).toEqual(tariff);
    expect(readSystemSetting("tariff_doc", { nonsense: true })).toEqual(EMPTY_TARIFF);
  });
});

describe("tariff versions", () => {
  const b: TariffDoc = { ...tariff, offPeakRatePerKwh: 99 };
  const slices = [
    { from: -Infinity, tariff },
    { from: 1000, tariff: b },
  ];

  it("picks the version in force at an instant (a start belongs to the new version)", () => {
    expect(tariffAt(slices, -5_000_000).tariff).toBe(tariff);
    expect(tariffAt(slices, 999).tariff).toBe(tariff);
    expect(tariffAt(slices, 1000).tariff).toBe(b);
    expect(tariffAt(slices, 5000).tariff).toBe(b);
  });

  it("accepts a date or an hour-precise date-time as a start and refuses other text", () => {
    for (const ok of ["2026-11-10", "2026-11-10T12:00", "2026-11-10T12:00:00+05:00", "2026-11-10T07:00:00Z"]) {
      expect(TariffVersionInputSchema.safeParse({ effectiveFrom: ok, tariff }).success).toBe(true);
    }
    for (const bad of ["soon", "10/11/2026", "2026-11-10 12:00"]) {
      expect(TariffVersionInputSchema.safeParse({ effectiveFrom: bad, tariff }).success).toBe(false);
    }
    expect(TariffVersionInputSchema.safeParse({ tariff }).success).toBe(true);
  });
});

describe("a rate set with no energy rates cannot be saved (owner answer 149)", () => {
  const save = (change: Record<string, unknown>) =>
    TariffVersionInputSchema.safeParse({
      tariff: { ...EMPTY_TARIFF, mdiRatePerKw: 1250, ...change },
    }).success;

  it("needs the off-peak rate, and the peak rate when there are peak hours", () => {
    const peakWindows = [{ startHour: 18, endHour: 22 }];
    expect(save({})).toBe(false);
    expect(save({ peakRatePerKwh: 41 })).toBe(false);
    expect(save({ peakWindows, offPeakRatePerKwh: 32 })).toBe(false);
    expect(save({ peakWindows, offPeakRatePerKwh: 32, peakRatePerKwh: 41 })).toBe(true);
    expect(save({ offPeakRatePerKwh: 32 })).toBe(true);
  });

  it("takes 0 as a rate (a stopped charge), and still reads a stored set without rates", () => {
    expect(save({ offPeakRatePerKwh: 0 })).toBe(true);
    expect(TariffDocSchema.safeParse(EMPTY_TARIFF).success).toBe(true);
  });
});
