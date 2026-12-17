import { describe, expect, it } from "vitest";
import {
  GAP_OVER_24H_WARNING,
  estimatedEnergyLines,
  estimatedEnergyNote,
  formatGapDuration,
  gapStats,
  gapStatsOfMeters,
  unallocatedExcludedNote,
  unallocatedNote,
  unallocatedOfEnergy,
} from "./energy";

const hour = (g: number) => ({ gapMinutes: g, expectedMinutes: 60 });
const run = (n: number, g = 60) => Array.from({ length: n }, () => hour(g));

describe("estimated gap energy (C-2, owner answers 171 and 172)", () => {
  it("writes durations the way the owner asked: 3 h 10 min", () => {
    expect(formatGapDuration(190)).toBe("3 h 10 min");
    expect(formatGapDuration(10)).toBe("10 min");
    expect(formatGapDuration(120)).toBe("2 h");
    expect(estimatedEnergyNote(190)).toBe(
      "Includes 3 h 10 min of estimated energy (from meter counter)",
    );
  });

  it("warns above 24 h and not at exactly 24 h (minutes of a run of hours)", () => {
    // exactly 24 hours: 24 full hours = 1440 estimated minutes, no warning
    expect(gapStats(run(24)).longest).toBe(1440);
    expect(gapStats(run(24)).inLong.some(Boolean)).toBe(false);
    // 24 h and 1 min: the run is 1441 minutes, every bucket of it is warned
    const g = gapStats([hour(1), ...run(24)]);
    expect(g.longest).toBe(1441);
    expect(g.inLong.every(Boolean)).toBe(true);
    expect(g.total).toBe(1441);
  });

  it("does not join two gaps in neighbouring buckets", () => {
    // gap A (60 + 30 min) ends inside bucket 1, gap B (20 min) starts inside bucket 2: 90 and 20, never 110
    const g = gapStats([hour(60), hour(30), hour(20), hour(0)]);
    expect(g.longest).toBe(90);
    expect(g.total).toBe(110);
  });

  it("a source with several meters counts the same outage once", () => {
    const rows = [
      [hour(60), hour(60), hour(60)],
      [hour(30), hour(0), hour(30)],
    ];
    expect(gapStatsOfMeters(rows).total).toBe(90);
  });

  it("report lines: estimated minutes, the MDI line, the 24 h warning, the unallocated line", () => {
    expect(estimatedEnergyLines({})).toEqual([]);
    expect(
      estimatedEnergyLines({ gapMinutes: 190, longestGapMinutes: 190 }),
    ).toEqual([
      "Includes 3 h 10 min of estimated energy (from meter counter). Estimated intervals are not used for demand (MDI).",
    ]);
    const long = estimatedEnergyLines({
      gapMinutes: 1500,
      longestGapMinutes: 1500,
    });
    expect(long[0]).toContain(GAP_OVER_24H_WARNING);
    expect(estimatedEnergyLines({ unallocated: 1234.56, unit: "kWh" })).toEqual(
      ["Unallocated energy: 1,234.6 kWh."],
    );
    expect(unallocatedNote(5, "kvarh")).toBe("Unallocated energy: 5 kvarh");
  });

  it("the unallocated line where the figure is not in a total, and its sum over meters", () => {
    expect(unallocatedExcludedNote(11520, "kWh", "CO2")).toBe(
      "Unallocated energy: 11,520 kWh (not in CO2)",
    );
    const e = {
      tags: [
        { deviceId: "a", unallocatedKwh: 100 },
        { deviceId: "b" },
        { deviceId: "c", unallocatedKwh: 20.5 },
      ],
    };
    expect(unallocatedOfEnergy(e)).toBe(120.5);
    expect(unallocatedOfEnergy(e, ["a", "b"])).toBe(100);
    expect(unallocatedOfEnergy(undefined)).toBe(0);
  });
});
