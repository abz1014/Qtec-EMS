/**
 * Site settings (AD-A1): stored in app.site_setting as one JSON object per key, `{"v": <number>}`.
 * Contract MDI is the maximum demand the site agreed with its utility; the Plant Summary uses it as a limit.
 */
import { z } from "zod";
import {
  DEMAND_INTERVALS,
  DEMAND_METHODS,
  type DemandIntervalMin,
  type DemandMethod,
} from "./demand";
import { LIMIT_BOUNDS, type LimitName, type SiteLimits } from "./limits";

export const SETTING_CONTRACT_MDI_KW = "contract_mdi_kw";
export const SETTING_EMISSION_FACTOR = "emission_factor_kg_per_kwh";

/** The bad-reading guard (migration 0029) reads this key; it falls back to the default when not set. */
export const SETTING_ENERGY_GUARD_TOLERANCE = "energy_guard_tolerance";
export const ENERGY_GUARD_TOLERANCE_DEFAULT = 1.5;
/** Below 1 the guard would hold readings under the meter's own Max kW. */
export const ENERGY_GUARD_TOLERANCE_MIN = 1;
export const ENERGY_GUARD_TOLERANCE_MAX = 10;

/** GET and PUT /api/v1/settings/site/:id. A value that was never set is null (never 0). */
export interface SiteSettings extends SiteLimits {
  siteId: string;
  contractMdiKw: number | null;
  emissionFactorKgPerKwh: number | null;
  /** Demand interval in minutes (F-2, A1); 30 when never set. */
  demandIntervalMin: DemandIntervalMin;
  /** fixed blocks aligned to the clock, or sliding; fixed when never set. */
  demandMethod: DemandMethod;
  energyGuardTolerance: number | null;
  /** false on SQL Server, which has no bad-reading guard; absent otherwise. */
  energyGuardSupported?: false;
}

/** Reads a positive finite number out of a stored `{v: n}` value; anything else is "not set". */
export function settingNumber(value: unknown): number | null {
  if (typeof value !== "object" || value === null) return null;
  const v = (value as { v?: unknown }).v;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/** Upper bounds only guard against typos. */
export const MDI_MAX_KW = 10_000_000;
/** kg CO2 per kWh. */
export const EMISSION_FACTOR_MAX = 10;

const nullablePositive = (max: number) =>
  z.number().finite().positive().max(max).nullable();

const limit = (name: LimitName) => {
  const b = LIMIT_BOUNDS[name];
  const n = z.number().finite().positive().max(b.max);
  return (b.min === undefined ? n : n.min(b.min)).nullable().optional();
};

/** PUT /settings/site/:id body. Omitted keys are left unchanged; null clears a value. */
export const SiteSettingsUpdateSchema = /* @__PURE__ */ z
  .object({
    contractMdiKw: nullablePositive(MDI_MAX_KW).optional(),
    emissionFactorKgPerKwh: nullablePositive(EMISSION_FACTOR_MAX).optional(),
    demandIntervalMin: z
      .union([z.literal(DEMAND_INTERVALS[0]), z.literal(DEMAND_INTERVALS[1])])
      .optional(),
    demandMethod: z.enum(DEMAND_METHODS).optional(),
    energyGuardTolerance: z
      .number()
      .finite()
      .min(ENERGY_GUARD_TOLERANCE_MIN)
      .max(ENERGY_GUARD_TOLERANCE_MAX)
      .nullable()
      .optional(),
    vlnNominalV: limit("vlnNominalV"),
    vllNominalV: limit("vllNominalV"),
    voltageWarnPct: limit("voltageWarnPct"),
    voltageAlarmPct: limit("voltageAlarmPct"),
    vUnbalanceAlarmPct: limit("vUnbalanceAlarmPct"),
    freqNominalHz: limit("freqNominalHz"),
    freqWarnHz: limit("freqWarnHz"),
    freqAlarmHz: limit("freqAlarmHz"),
    iUnbalanceAlarmPct: limit("iUnbalanceAlarmPct"),
    thdVWarnPct: limit("thdVWarnPct"),
    thdVAlarmPct: limit("thdVAlarmPct"),
    pfWarnMin: limit("pfWarnMin"),
    pfAlarmMin: limit("pfAlarmMin"),
    mdiWarnPct: limit("mdiWarnPct"),
    mdiAlarmPct: limit("mdiAlarmPct"),
    /** With `energyGuardTolerance`: the value the change was made from. Another one stored by then is a 409. */
    energyGuardToleranceWas: z.number().finite().nullable().optional(),
  })
  .strict()
  .refine(
    (p) =>
      p.energyGuardTolerance === undefined ||
      p.energyGuardToleranceWas !== undefined,
    {
      path: ["energyGuardToleranceWas"],
      message:
        "Send the tolerance you changed it from (null when none was set)",
    },
  )
  .refine(
    (p) =>
      p.energyGuardToleranceWas === undefined ||
      p.energyGuardTolerance !== undefined,
    {
      path: ["energyGuardTolerance"],
      message: "Send the new tolerance with the one you changed it from",
    },
  );
export type SiteSettingsUpdate = z.infer<typeof SiteSettingsUpdateSchema>;
