/**
 * Tariff and cost (R8, built in the redesign). The tariff is a site-wide setting stored under the system
 * setting key `tariff_doc`; rates are PKR and are entered by the user in Setup. Until the energy rates are
 * set, `GET /cost` answers `configured: false` and the cost gadgets show the Preview state with sample
 * values and a link to Setup.
 *
 * Meter-selection rules for `GET /cost` (shared resolver): an empty `nodeIds` list means the site total
 * meter; an ancestor wins over its descendants (never both); retired meters are never counted.
 */
import { z } from "zod";

export const TARIFF_SCHEMA_VERSION = 1 as const;
export const TARIFF_CURRENCY = "PKR" as const;
export const TARIFF_RATE_MAX = 1_000_000;

/** Site-local hours [startHour, endHour), 0-24, end exclusive. Split a window that crosses midnight in two. */
export const TariffWindowSchema = /* @__PURE__ */ z
  .object({
    startHour: /* @__PURE__ */ z.number().int().min(0).max(23),
    endHour: /* @__PURE__ */ z.number().int().min(1).max(24),
  })
  .refine((w) => w.endHour > w.startHour, "endHour must be after startHour");
export type TariffWindow = z.infer<typeof TariffWindowSchema>;

const rate = () =>
  /* @__PURE__ */ z.number().finite().min(0).max(TARIFF_RATE_MAX).nullable();

/** The stored `tariff_doc`. A null rate means "not set"; 0 is a real (free) rate. */
export const TariffDocSchema = /* @__PURE__ */ z
  .object({
    schemaVersion: /* @__PURE__ */ z.literal(TARIFF_SCHEMA_VERSION),
    currency: /* @__PURE__ */ z.literal(TARIFF_CURRENCY),
    /** Peak hours (site time). Every other hour is off-peak. Windows must not overlap. */
    peakWindows: /* @__PURE__ */ z.array(TariffWindowSchema).max(6),
    /** PKR per kWh in peak hours. */
    peakRatePerKwh: rate(),
    /** PKR per kWh outside peak hours. */
    offPeakRatePerKwh: rate(),
    /** PKR per kW of the monthly peak demand (MDI charge). */
    mdiRatePerKw: rate(),
    /** PKR per month. */
    fixedChargePerMonth: rate(),
  })
  .superRefine((doc, ctx) => {
    const w = [...doc.peakWindows].sort((a, b) => a.startHour - b.startHour);
    for (let i = 1; i < w.length; i++)
      if (w[i]!.startHour < w[i - 1]!.endHour)
        ctx.addIssue({
          code: "custom",
          path: ["peakWindows"],
          message: "Peak windows must not overlap",
        });
  });
export type TariffDoc = z.infer<typeof TariffDocSchema>;

/** Nothing configured (the default). */
export const EMPTY_TARIFF: TariffDoc = {
  schemaVersion: TARIFF_SCHEMA_VERSION,
  currency: TARIFF_CURRENCY,
  peakWindows: [],
  peakRatePerKwh: null,
  offPeakRatePerKwh: null,
  mdiRatePerKw: null,
  fixedChargePerMonth: null,
};

/**
 * True when energy cost can be computed: the off-peak rate is set, and the peak rate is set when peak
 * windows exist. MDI and fixed charges are optional (null counts as 0 and is reported as not set).
 */
export function isTariffConfigured(t: TariffDoc | null | undefined): boolean {
  if (!t || t.offPeakRatePerKwh === null) return false;
  return t.peakWindows.length === 0 || t.peakRatePerKwh !== null;
}

/** Whether a site-local hour (0-23) is a peak hour. */
export function isPeakHour(t: TariffDoc, hour: number): boolean {
  return t.peakWindows.some((w) => hour >= w.startHour && hour < w.endHour);
}

/** GET /api/v1/cost query. Comma-separated node ids; empty or absent = the site total meter. */
export const CostQuerySchema = /* @__PURE__ */ z.object({
  nodeIds: /* @__PURE__ */ z.string().max(2000).optional(),
  from: /* @__PURE__ */ z.string().min(10).max(40),
  to: /* @__PURE__ */ z.string().min(10).max(40),
  grain: /* @__PURE__ */ z.enum(["day", "month", "total"]).default("total"),
});
export type CostQuery = z.input<typeof CostQuerySchema>;

/** The four cost components of the mockup (`cost` in demo-data). All PKR. */
export interface CostComponents {
  offpeak: number | null;
  peak: number | null;
  mdi: number | null;
  fixed: number | null;
  /** Sum of the components that exist; null when none could be computed. */
  total: number | null;
}

export interface CostBucket extends CostComponents {
  /** Bucket start, site ISO with +05:00. */
  ts: string;
  /**
   * True when the bucket has energy for some of its hours but not all of them, so its energy cost is
   * under-counted. A bucket with no energy at all is not partial: its amounts are null (a dash).
   * Optional and additive: older servers and the mocks omit it.
   */
  partial?: boolean;
}

/** GET /api/v1/cost response. `configured: false` carries no amounts (the UI shows sample values + Preview). */
export interface CostResponse {
  configured: boolean;
  currency: typeof TARIFF_CURRENCY;
  from: string;
  to: string;
  /** Energy by window, kWh, from the shared energy service. */
  offpeakKwh: number | null;
  peakKwh: number | null;
  /** Monthly peak demand (kW) the MDI charge was computed on; null when not available. */
  mdiPeakKw: number | null;
  totals: CostComponents;
  /** Present when grain is day or month. */
  buckets: CostBucket[];
  /** Human readable data problems (missing rates, incomplete energy). */
  warnings: string[];
  /** A meter of this cost is missing or under 95% of the period: no loss may be worked out from it (answer 18). */
  incomplete?: boolean;
}

/**
 * Tariff versions (plan item C-3, owner decision OD-06). Each version is a full `TariffDoc` and the site
 * instant it takes effect; an hour is priced with the version in force at that hour (site time). Version 1
 * has `effectiveFrom: null` ("from the beginning"). PostgreSQL only: on SQL Server the version endpoints
 * answer 501 and the single stored tariff is used as before.
 *
 * Defaults kept until the owner decides (see the C-3 PR "Waiting for the owner"): a start is a whole site
 * hour (the cost is per hour), written as a date (site midnight) or a date-time; a start may be in the past
 * (the months from then on are priced with the new rates); the MDI and fixed charge of a month that
 * straddles a start are split by the share of the month each version covers.
 */
export interface TariffVersion {
  id: string;
  /** Site ISO with +05:00, or null = from the beginning (version 1 only). */
  effectiveFrom: string | null;
  tariff: TariffDoc;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  /** True for the version in force now. */
  inForce: boolean;
}

/** GET /api/v1/cost/tariff/versions. Versions are ordered by start (version 1 first). */
export interface TariffVersionList {
  versions: TariffVersion[];
}

/** A start: `YYYY-MM-DD` (site midnight) or an ISO date-time on a whole site hour. */
const startField = () =>
  /* @__PURE__ */ z
    .string()
    .min(10)
    .max(40)
    .regex(
      /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/,
      "start must be a date (YYYY-MM-DD) or an ISO date-time",
    );

export const NO_ENERGY_RATES_MESSAGE =
  "Enter the energy rates: the off-peak rate, and the peak rate when there are peak hours";

/** POST body (effectiveFrom required once a version exists; ignored for the very first version) and PUT body. */
export const TariffVersionInputSchema = /* @__PURE__ */ z.object({
  effectiveFrom: /* @__PURE__ */ startField().nullish(),
  /** A rate set with no energy rates is a setup error and cannot be saved (owner answer 149). */
  tariff: /* @__PURE__ */ TariffDocSchema.refine(
    isTariffConfigured,
    NO_ENERGY_RATES_MESSAGE,
  ),
});
export type TariffVersionInput = z.infer<typeof TariffVersionInputSchema>;

/** A stored version as the calculation sees it: `from` is epoch ms, -Infinity for version 1. */
export interface TariffSlice {
  from: number;
  tariff: TariffDoc;
}

/** The slice in force at `t` (the last one starting at or before `t`), or the first one. Slices sorted by `from`. */
export function tariffAt(slices: readonly TariffSlice[], t: number): TariffSlice {
  let hit = slices[0]!;
  for (const s of slices) {
    if (s.from <= t) hit = s;
    else break;
  }
  return hit;
}
