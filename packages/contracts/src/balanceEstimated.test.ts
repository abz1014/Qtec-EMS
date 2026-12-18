import { describe, expect, it } from "vitest";
import { balanceEstimatedNote, estimatedPart } from "./balance";

describe("estimated energy on the balance (owner answer, 2026-12-18, part 2)", () => {
  it("the loss % carries a note above 5% estimated, and not at or below 5%", () => {
    expect(balanceEstimatedNote({ estimatedPct: 5.01 })).toMatch(/includes estimated energy \(5%/);
    expect(balanceEstimatedNote({ estimatedPct: 20 })).toMatch(/\(20%/);
    expect(balanceEstimatedNote({ estimatedPct: 5 })).toBeNull();
    expect(balanceEstimatedNote({ estimatedPct: 0 })).toBeNull();
    expect(balanceEstimatedNote({ estimatedPct: null })).toBeNull();
    expect(balanceEstimatedNote({})).toBeNull();
  });
  it("the estimated mark shows only when some of the kWh is estimated", () => {
    const f = (v: number) => String(v);
    expect(estimatedPart(12, f)).toBe("12 kWh estimated");
    expect(estimatedPart(0, f)).toBe("");
    expect(estimatedPart(null, f)).toBe("");
    expect(estimatedPart(undefined, f)).toBe("");
  });
});
