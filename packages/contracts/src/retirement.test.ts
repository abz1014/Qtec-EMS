import { describe, expect, it } from "vitest";
import { retiredForWindow, retiredIdsForWindow, retirementShare } from "./retirement";

const from = new Date("2025-03-10T00:00:00Z");
const to = new Date("2025-03-20T00:00:00Z");

describe("retirementShare (OD-05)", () => {
  it("a live meter counts for the whole window", () => {
    expect(retirementShare({ enabled: true }, from, to)).toEqual({
      counts: true,
      until: null,
    });
  });
  it("a retired meter with no known date never counts", () => {
    expect(retirementShare({ enabled: false }, from, to).counts).toBe(false);
    expect(retirementShare({ enabled: false, retiredAt: null }, from, to).counts).toBe(false);
    expect(retirementShare({ enabled: false, retiredAt: "junk" }, from, to).counts).toBe(false);
  });
  it("retired inside the window counts until the date", () => {
    const s = retirementShare({ enabled: false, retiredAt: "2025-03-15T00:00:00Z" }, from, to);
    expect(s.counts && s.until?.toISOString()).toBe("2025-03-15T00:00:00.000Z");
  });
  it("retired at or after the window end counts fully; at or before the start not at all", () => {
    expect(retirementShare({ enabled: false, retiredAt: to }, from, to)).toEqual({
      counts: true,
      until: null,
    });
    expect(retiredForWindow({ enabled: false, retiredAt: from }, from, to)).toBe(true);
    expect(retiredForWindow({ enabled: false, retiredAt: "2025-03-01T00:00:00Z" }, from, to)).toBe(
      true,
    );
  });
  it("retiredIdsForWindow lists the devices that count for nothing", () => {
    const ids = retiredIdsForWindow(
      [
        { id: "a", enabled: true },
        { id: "b", enabled: false },
        { id: "c", enabled: false, retiredAt: "2025-03-15T00:00:00Z" },
      ],
      from,
      to,
    );
    expect([...ids]).toEqual(["b"]);
  });
});
