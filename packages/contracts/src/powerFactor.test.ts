import { describe, expect, it } from "vitest";
import {
  addPfEnergies,
  PF_ENERGY_TAGS,
  powerFactors,
  type PfEnergies,
} from "./powerFactor";
import { powerFactors as fromIndex } from "./index";

const e = (
  kwh: number | null,
  laggingKvarh: number | null,
  leadingKvarh: number | null,
): PfEnergies => ({ kwh, laggingKvarh, leadingKvarh });
const none = { billing: null, net: null };

describe("powerFactors", () => {
  it("gives 0.800 for both with no leading energy", () => {
    const pf = powerFactors([e(800, 600, 0)]);
    expect(pf.billing?.toFixed(3)).toBe("0.800");
    expect(pf.net?.toFixed(3)).toBe("0.800");
  });

  it("gives leading energy no credit on the bill, only in the net figure", () => {
    const pf = powerFactors([e(800, 600, 200)]);
    expect(pf.billing?.toFixed(3)).toBe("0.800");
    expect(pf.net?.toFixed(3)).toBe("0.894");
  });

  it("handles more leading than lagging energy", () => {
    const pf = powerFactors([e(800, 200, 600)]);
    expect(pf.billing).toBeCloseTo(800 / Math.hypot(800, 200), 12);
    expect(pf.net).toBeCloseTo(800 / Math.hypot(800, 400), 12);
  });

  it("gives no figure when one of several meters is missing an energy", () => {
    const whole = e(800, 600, 0);
    expect(powerFactors([whole, e(null, 10, 0)])).toEqual(none);
    expect(powerFactors([whole, e(100, null, 0)])).toEqual(none);
    const noLeading = powerFactors([whole, e(100, 50, null)]);
    expect(noLeading.billing).toBeCloseTo(900 / Math.hypot(900, 650), 12);
    expect(noLeading.net).toBeNull();
  });

  it("gives no figure without meters or without kWh", () => {
    expect(powerFactors([])).toEqual(none);
    expect(powerFactors([e(0, 0, 0)])).toEqual(none);
    expect(powerFactors([e(0, 600, 200)])).toEqual(none);
  });

  it("is 1 only when the reactive energy was really read as zero", () => {
    expect(powerFactors([e(500, 0, 0)])).toEqual({ billing: 1, net: 1 });
  });

  it("refuses negative and non-finite amounts", () => {
    for (const bad of [
      e(-1, 0, 0),
      e(1, -1, 0),
      e(1, 0, -1),
      e(Number.NaN, 0, 0),
      e(1, Number.POSITIVE_INFINITY, 0),
    ]) {
      expect(() => powerFactors([bad])).toThrow(RangeError);
      // also behind a meter that already made the total missing
      expect(() => powerFactors([e(null, null, null), bad])).toThrow(
        RangeError,
      );
    }
  });

  it("adds the energies first, which is not the average of the meters' PFs", () => {
    const a = e(1000, 0, 0);
    const b = e(100, 100, 0);
    const together = powerFactors([a, b]).billing!;
    const averaged =
      (powerFactors([a]).billing! + powerFactors([b]).billing!) / 2;
    expect(addPfEnergies([a, b])).toEqual(e(1100, 100, 0));
    expect(together.toFixed(3)).toBe("0.996");
    expect(averaged.toFixed(3)).toBe("0.854");
  });

  it("keeps the lagging and leading counter tags in one place", () => {
    expect(PF_ENERGY_TAGS).toEqual({
      kwh: "e_act_del",
      laggingKvarh: "e_react_del",
      leadingKvarh: "e_react_rec",
    });
    expect(fromIndex).toBe(powerFactors);
  });
});
