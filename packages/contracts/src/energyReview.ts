/**
 * Review of held energy readings (Max kW guard, C-1; job MK-3; docs/db-contract.md 3.9). A counter jump above what
 * the meter could have used is held and counted nowhere until an engineer or admin decides. PostgreSQL only.
 * Active, reactive and apparent energy are all guarded, so every quantity comes with its unit.
 *
 *   GET  /energy-guard/held            the open jumps, or the reviewed ones (?status=reviewed)
 *   GET  /energy-guard/held/:id        one jump with the readings around it
 *   POST /energy-guard/held/:id/review the decision (permission `energy.review`)
 *   GET  /energy-guard/reviews         the log of decisions, newest first
 */
import { z } from "zod";

/** What can be decided today. */
export const ENERGY_REVIEW_REQUEST_DECISIONS = ["accept", "reject"] as const;
/**
 * What a stored review can hold. `meter_replaced` (OD-01) is refused by the API until the replacement record is
 * designed (MK-7): it would drop the energy for good without recording the replacement. A stored one stays readable.
 */
export const ENERGY_REVIEW_DECISIONS = ["accept", "reject", "meter_replaced"] as const;
export type EnergyReviewDecision = (typeof ENERGY_REVIEW_DECISIONS)[number];

/** Which of the two readings of a jump: the one before it or the one after it. */
export const ENERGY_REVIEW_READINGS = ["previous", "current"] as const;
export type EnergyReviewReading = (typeof ENERGY_REVIEW_READINGS)[number];

/** `<tag id>.<earlier reading>.<later reading>`, the times in microseconds since 1970 UTC. */
export const HELD_ENERGY_ID_RE = /^([1-9]\d{0,8})\.(\d{1,18})\.(\d{1,18})$/;
export const ENERGY_REVIEW_NOTE_MAX = 500;
export const HELD_ENERGY_PAGE_SIZE = 50;
export const HELD_ENERGY_PAGE_SIZE_MAX = 200;
/** Good readings returned on each side of a held jump. */
export const HELD_ENERGY_CONTEXT_READINGS = 10;

/**
 * Body of POST /energy-guard/held/:id/review. The reviewer's name is taken from the session, never from the body.
 * `wrongReading` goes with `reject` only. `previousValue` and `currentValue` are the two counter values the user was
 * shown (`previous.value`, `current.value`): if they are different now, nothing is saved and the answer is 409.
 */
export const EnergyReviewRequestSchema = /* @__PURE__ */ z
  .object({
    decision: /* @__PURE__ */ z.enum(ENERGY_REVIEW_REQUEST_DECISIONS),
    wrongReading: /* @__PURE__ */ z.enum(ENERGY_REVIEW_READINGS).optional(),
    note: /* @__PURE__ */ z.string().trim().min(1, "a note is required").max(ENERGY_REVIEW_NOTE_MAX),
    previousValue: /* @__PURE__ */ z.number(),
    currentValue: /* @__PURE__ */ z.number(),
  })
  .strict()
  .refine((b) => (b.decision === "reject") === (b.wrongReading !== undefined), {
    message: "wrongReading is required for reject and not allowed otherwise",
    path: ["wrongReading"],
  });
export type EnergyReviewRequest = z.infer<typeof EnergyReviewRequestSchema>;

/**
 * Whether the totals already show the decision. `pending`: the recount is queued, normally done within about 15
 * minutes of the decision (`expectedBy`). `late`: that time has passed and the recount is still waiting.
 * `updated`: the totals include it. `held_again`: accepted, but a jump over the same time is held again (a later
 * reading in the same minute, or a changed value), so it is out of the totals: see `heldAgainId`.
 * `unchanged`: the decision changes no total (meter replaced).
 *
 * A reject with a `heldAgainId` reads `updated`, but the energy between the good readings may still be out of the
 * totals: look at that item.
 *
 * A finished decision can stop being finished: when other late data for the same time is queued, it reads `pending`
 * again, or `late` once 15 minutes have passed since the decision.
 */
export const EnergyReviewTotalsSchema = /* @__PURE__ */ z.object({
  status: /* @__PURE__ */ z.enum(["pending", "late", "updated", "held_again", "unchanged"]),
  /** Decision time plus 15 minutes; set while `pending` or `late`. */
  expectedBy: /* @__PURE__ */ z.string().nullable(),
});
export type EnergyReviewTotals = z.infer<typeof EnergyReviewTotalsSchema>;

export const EnergyReviewSchema = /* @__PURE__ */ z.object({
  /**
   * The key of a row in the reviewed list and the log. The item `id` is not unique there: a unit correction copies a
   * decision into the new unit, and a changed reading can be decided twice.
   */
  id: /* @__PURE__ */ z.string(),
  decision: /* @__PURE__ */ z.enum(ENERGY_REVIEW_DECISIONS),
  wrongReading: /* @__PURE__ */ z.enum(ENERGY_REVIEW_READINGS).nullable(),
  reviewedBy: /* @__PURE__ */ z.string(),
  reviewedAt: /* @__PURE__ */ z.string(),
  note: /* @__PURE__ */ z.string(),
  totals: EnergyReviewTotalsSchema,
  /**
   * Reject: the stretch between the good readings was held again. Accept: a jump over the same time is held again.
   * The id of that item.
   */
  heldAgainId: /* @__PURE__ */ z.string().nullable(),
  /** The item of `heldAgainId` is still waiting for a decision; false when there is none. */
  heldAgainOpen: /* @__PURE__ */ z.boolean(),
});
export type EnergyReview = z.infer<typeof EnergyReviewSchema>;

const ReadingSchema = /* @__PURE__ */ z.object({
  time: /* @__PURE__ */ z.string(),
  /** Counter value in the unit of the tag. */
  value: /* @__PURE__ */ z.number(),
});

export const HeldEnergySchema = /* @__PURE__ */ z.object({
  id: /* @__PURE__ */ z.string(),
  status: /* @__PURE__ */ z.enum(["open", "reviewed"]),
  siteId: /* @__PURE__ */ z.string(),
  siteName: /* @__PURE__ */ z.string(),
  deviceId: /* @__PURE__ */ z.string(),
  deviceName: /* @__PURE__ */ z.string(),
  deviceEnabled: /* @__PURE__ */ z.boolean(),
  /** Set for a retired meter with a retirement date. */
  retiredAt: /* @__PURE__ */ z.string().nullable(),
  tagKey: /* @__PURE__ */ z.string(),
  unit: /* @__PURE__ */ z.string().nullable(),
  previous: ReadingSchema,
  current: ReadingSchema,
  /** The energy of the jump, in `jumpUnit`. */
  jump: /* @__PURE__ */ z.number(),
  /** The most the meter could have used, in `jumpUnit`: `limit` x time between the readings (>= 1 minute) x `tolerance`. */
  allowed: /* @__PURE__ */ z.number(),
  jumpUnit: /* @__PURE__ */ z.enum(["kWh", "kvarh", "kVAh"]),
  /** The Max kW (or kvar, kVA) the jump was judged by. */
  limit: /* @__PURE__ */ z.number(),
  limitUnit: /* @__PURE__ */ z.enum(["kW", "kvar", "kVA"]),
  tolerance: /* @__PURE__ */ z.number(),
  /** Where the limit came from. */
  limitSource: /* @__PURE__ */ z.enum(["entered", "derived", "default"]).nullable(),
  /** When the jump was held; null if that is no longer known. */
  heldAt: /* @__PURE__ */ z.string().nullable(),
  review: /* @__PURE__ */ EnergyReviewSchema.nullable(),
  /**
   * Replaced meters (F-11): only for a meter that is in a replacement link. `deviceId` is the current meter of the
   * place whose figures this jump belongs to; null = all of it lies outside the meter's own time there (before it
   * took over, or after it left), so it is in no place's figures. `since`: when it took over, null for the
   * first meter of the place. `until`: when the meter left, null for the current one.
   */
  place: /* @__PURE__ */ z
    .object({
      deviceId: /* @__PURE__ */ z.string().nullable(),
      since: /* @__PURE__ */ z.string().nullable(),
      until: /* @__PURE__ */ z.string().nullable(),
    })
    .optional(),
});
export type HeldEnergy = z.infer<typeof HeldEnergySchema>;

/** The answer to POST /energy-guard/held/:id/review. */
export const EnergyReviewResultSchema = /* @__PURE__ */ HeldEnergySchema.extend({
  /** Reject: the other held items that had the rejected reading, so they are closed too. Empty otherwise. */
  alsoClosed: /* @__PURE__ */ z.array(/* @__PURE__ */ z.string()),
});
export type EnergyReviewResult = z.infer<typeof EnergyReviewResultSchema>;

/** GET /energy-guard/held and GET /energy-guard/reviews. */
export const HeldEnergyPageSchema = /* @__PURE__ */ z.object({
  items: /* @__PURE__ */ z.array(HeldEnergySchema),
  total: /* @__PURE__ */ z.number(),
  page: /* @__PURE__ */ z.number(),
  pageSize: /* @__PURE__ */ z.number(),
});
export type HeldEnergyPage = z.infer<typeof HeldEnergyPageSchema>;

/** GET /energy-guard/report-notes: what a report says about held readings; empty when none are concerned. */
export interface HeldReportNotes {
  notes: string[];
}

/**
 * The item shows the values at the time of the decision; the readings show the values stored now.
 *
 * GET /energy-guard/held/:id. `readings` are good readings as stored now, in time order; the two readings of the jump
 * are always among them. Each has its own `unit`: after a unit correction it can differ from the item's `unit`, which
 * is the one the decision was taken in, so never compare the two without it.
 */
export const HeldEnergyDetailSchema = /* @__PURE__ */ HeldEnergySchema.extend({
  readings: /* @__PURE__ */ z.array(
    /* @__PURE__ */ ReadingSchema.extend({
      unit: /* @__PURE__ */ z.string().nullable(),
      /** Marks the two readings of this jump. */
      role: /* @__PURE__ */ z.enum(ENERGY_REVIEW_READINGS).nullable(),
      /** A review marked this reading as wrong. */
      rejected: /* @__PURE__ */ z.boolean(),
    }),
  ),
});
export type HeldEnergyDetail = z.infer<typeof HeldEnergyDetailSchema>;
