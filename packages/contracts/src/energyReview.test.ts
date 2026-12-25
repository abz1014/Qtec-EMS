import { describe, expect, it } from "vitest";
import { EnergyReviewRequestSchema, HELD_ENERGY_ID_RE } from "./energyReview";

const seen = { previousValue: 1, currentValue: 2 };
const ok = (b: object) => EnergyReviewRequestSchema.safeParse({ ...seen, ...b }).success;

describe("energy review request", () => {
  it("needs a note, and a wrong reading for reject only", () => {
    expect(ok({ decision: "accept", note: "n" })).toBe(true);
    expect(ok({ decision: "meter_replaced", note: "n" })).toBe(false);
    expect(ok({ decision: "reject", wrongReading: "previous", note: "n" })).toBe(true);
    expect(ok({ decision: "reject", note: "n" })).toBe(false);
    expect(ok({ decision: "accept", wrongReading: "current", note: "n" })).toBe(false);
    expect(ok({ decision: "accept", note: "  " })).toBe(false);
    expect(ok({ decision: "accept" })).toBe(false);
    expect(ok({ decision: "accept", note: "n", reviewedBy: "x" })).toBe(false);
    // the two counter values the user was shown are required
    expect(EnergyReviewRequestSchema.safeParse({ decision: "accept", note: "n" }).success).toBe(false);
    expect(ok({ decision: "accept", note: "n", currentValue: "2" })).toBe(false);
  });
  it("matches ids of the form tag.earlier.later", () => {
    expect(HELD_ENERGY_ID_RE.test("1.10.20")).toBe(true);
    expect(HELD_ENERGY_ID_RE.test("0.10.20")).toBe(false);
    expect(HELD_ENERGY_ID_RE.test("1.10")).toBe(false);
  });
});
