/**
 * Review of held energy readings (Max kW guard, C-1; job MK-3; docs/db-contract.md 3.9). A counter jump above what
 * the meter could have used is held and counted nowhere until an engineer or admin decides. PostgreSQL only.
 *
 *   GET  /energy-guard/held            the open jumps, or the reviewed ones (?status=reviewed)
 *   GET  /energy-guard/held/:id        one jump with the readings around it
 *   POST /energy-guard/held/:id/review the decision (permission `energy.review`)
 *   GET  /energy-guard/reviews         the log of decisions, newest first
 */
import { z } from "zod";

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
 * `wrongReading` goes with `reject` only.
 */
export const EnergyReviewRequestSchema = /* @__PURE__ */ z
  .object({
    decision: /* @__PURE__ */ z.enum(ENERGY_REVIEW_DECISIONS),
    wrongReading: /* @__PURE__ */ z.enum(ENERGY_REVIEW_READINGS).optional(),
    note: /* @__PURE__ */ z.string().trim().min(1, "a note is required").max(ENERGY_REVIEW_NOTE_MAX),
  })
  .strict()
  .refine((b) => (b.decision === "reject") === (b.wrongReading !== undefined), {
    message: "wrongReading is required for reject and not allowed otherwise",
    path: ["wrongReading"],
  });
export type EnergyReviewRequest = z.infer<typeof EnergyReviewRequestSchema>;

/**
 * Whether the totals already show the decision. `pending`: the recount is queued, `expectedBy` says by when.
 * `updated`: the totals include it. `unchanged`: the decision changes no total (meter replaced).
 */
export const EnergyReviewTotalsSchema = /* @__PURE__ */ z.object({
  status: /* @__PURE__ */ z.enum(["pending", "updated", "unchanged"]),
  expectedBy: /* @__PURE__ */ z.string().nullable(),
});
export type EnergyReviewTotals = z.infer<typeof EnergyReviewTotalsSchema>;

export const EnergyReviewSchema = /* @__PURE__ */ z.object({
  id: /* @__PURE__ */ z.string(),
  decision: /* @__PURE__ */ z.enum(ENERGY_REVIEW_DECISIONS),
  wrongReading: /* @__PURE__ */ z.enum(ENERGY_REVIEW_READINGS).nullable(),
  reviewedBy: /* @__PURE__ */ z.string(),
  reviewedAt: /* @__PURE__ */ z.string(),
  note: /* @__PURE__ */ z.string(),
  totals: EnergyReviewTotalsSchema,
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
  /** The energy of the jump. */
  jumpKwh: /* @__PURE__ */ z.number(),
  /** The limit the jump was judged by: `limitKw` x time between the readings (at least 1 minute) x `tolerance`. */
  limitKw: /* @__PURE__ */ z.number(),
  tolerance: /* @__PURE__ */ z.number(),
  allowedKwh: /* @__PURE__ */ z.number(),
  /** Null once the recount has removed the held row. */
  limitSource: /* @__PURE__ */ z.enum(["entered", "derived", "default"]).nullable(),
  heldAt: /* @__PURE__ */ z.string().nullable(),
  review: /* @__PURE__ */ EnergyReviewSchema.nullable(),
});
export type HeldEnergy = z.infer<typeof HeldEnergySchema>;

/** GET /energy-guard/held and GET /energy-guard/reviews. */
export const HeldEnergyPageSchema = /* @__PURE__ */ z.object({
  items: /* @__PURE__ */ z.array(HeldEnergySchema),
  total: /* @__PURE__ */ z.number(),
  page: /* @__PURE__ */ z.number(),
  pageSize: /* @__PURE__ */ z.number(),
});
export type HeldEnergyPage = z.infer<typeof HeldEnergyPageSchema>;

/** GET /energy-guard/held/:id. `readings` are good readings in time order. */
export const HeldEnergyDetailSchema = /* @__PURE__ */ HeldEnergySchema.extend({
  readings: /* @__PURE__ */ z.array(
    /* @__PURE__ */ ReadingSchema.extend({
      /** Marks the two readings of this jump. */
      role: /* @__PURE__ */ z.enum(ENERGY_REVIEW_READINGS).nullable(),
      /** A review marked this reading as wrong. */
      rejected: /* @__PURE__ */ z.boolean(),
    }),
  ),
});
export type HeldEnergyDetail = z.infer<typeof HeldEnergyDetailSchema>;
