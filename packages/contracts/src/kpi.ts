/**
 * Normalised KPIs (B5.0 / M10): energy divided by a user-entered denominator (production units, floor area,
 * ...). Denominators are entered per period in Setup (KPI inputs); there are no built-in names.
 */
import { z } from "zod";

export const KPI_PERIOD_GRAINS = ["day", "month", "year"] as const;
export type KpiPeriodGrain = (typeof KPI_PERIOD_GRAINS)[number];

/**
 * KPI ids are stored in varchar columns on SQL Server, where a non-ASCII character becomes '?' and different ids would
 * collide. So only ASCII letters, digits, underscore, dot and hyphen are accepted. (siteId is set by the server, never
 * typed by the user, so it is not restricted here.)
 */
export const KpiIdSchema = /* @__PURE__ */ z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[A-Za-z0-9_.-]+$/,
    "id may only contain letters A-Z, digits, underscore, dot and hyphen (no accents or other scripts)",
  );

export const KpiDenominatorSchema = /* @__PURE__ */ z.object({
  id: KpiIdSchema,
  siteId: /* @__PURE__ */ z.string().min(1).max(64),
  name: /* @__PURE__ */ z.string().trim().min(1).max(120),
  /** e.g. "tonnes", "m2". */
  unit: /* @__PURE__ */ z.string().trim().min(1).max(32),
  periodGrain: /* @__PURE__ */ z.enum(KPI_PERIOD_GRAINS),
  /** Start of the period, site ISO with +05:00. */
  periodStart: /* @__PURE__ */ z.string().min(10).max(40),
  value: /* @__PURE__ */ z.number().finite().positive().max(1e12),
  enteredBy: /* @__PURE__ */ z.string().max(200).nullable(),
  enteredAt: /* @__PURE__ */ z.string().max(40).nullable(),
});
export type KpiDenominator = z.infer<typeof KpiDenominatorSchema>;

/** An entry as the person saw it when they started to change or remove it. */
export const KpiDenominatorWasSchema = /* @__PURE__ */ z.object({
  name: /* @__PURE__ */ z.string().max(120),
  unit: /* @__PURE__ */ z.string().max(32),
  value: /* @__PURE__ */ z.number().finite(),
});
export type KpiDenominatorWas = z.infer<typeof KpiDenominatorWasSchema>;

/**
 * PUT /kpi-denominators: upserts entries by (id, periodStart) and clears the `remove` pairs (a wrong entry);
 * at most 500 of each per request. A remove-only request is valid; one with neither is not.
 */
export const KpiDenominatorsPutSchema = /* @__PURE__ */ z
  .object({
    entries: /* @__PURE__ */ z
      .array(
        KpiDenominatorSchema.omit({
          siteId: true,
          enteredBy: true,
          enteredAt: true,
        }).extend({
          /** Sent: saved only while the entry is still this (null: still not there), else 409. */
          was: /* @__PURE__ */ KpiDenominatorWasSchema.nullable().optional(),
        }),
      )
      .max(500)
      .default([]),
    remove: /* @__PURE__ */ z
      .array(
        /* @__PURE__ */ z.object({
          id: KpiIdSchema,
          periodStart: /* @__PURE__ */ z.string().min(10).max(40),
          was: /* @__PURE__ */ KpiDenominatorWasSchema.optional(),
        }),
      )
      .max(500)
      .optional(),
  })
  .strict()
  .refine((p) => p.entries.length > 0 || (p.remove?.length ?? 0) > 0, {
    message: "entries or remove must not be empty",
  });
export type KpiDenominatorsPut = z.infer<typeof KpiDenominatorsPutSchema>;

/** GET and PUT /kpi-denominators answer with the entries (PUT: every entry of the site after the save). */
export interface KpiDenominatorsResponse {
  entries: KpiDenominator[];
}

/** Energy per unit of the denominator; null when either is missing or the denominator is not positive. */
export function normalisedKpi(
  energyKwh: number | null | undefined,
  denominator: number | null | undefined,
): number | null {
  if (typeof energyKwh !== "number" || typeof denominator !== "number")
    return null;
  if (
    !Number.isFinite(energyKwh) ||
    !Number.isFinite(denominator) ||
    denominator <= 0
  )
    return null;
  return energyKwh / denominator;
}
