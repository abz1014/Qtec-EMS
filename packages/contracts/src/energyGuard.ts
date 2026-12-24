/**
 * The "Max kW" limit of the bad-reading guard (OD-01; owner answers Q5 and I-2, 2026-12-17). One place, so the
 * API, Setup and the guard itself agree. In order:
 *   1. the entered Max kW;
 *   2. else sqrt(3) x line-to-line voltage x CT primary, when both are entered (800 A at 400 V = 554 kW);
 *   3. else 5,000 kW.
 * `nominal_voltage_v` is never used here: it may be line-to-neutral.
 */

export const DEFAULT_MAX_KW = 5_000;

export const KW_LIMIT_SOURCES = ["entered", "ct_voltage", "default"] as const;
export type KwLimitSource = (typeof KW_LIMIT_SOURCES)[number];

/** sqrt(3) x V(line-to-line) x A(CT primary), in kW. Null unless both are entered. */
export function ctVoltageKw(ctPrimaryA: number | null, lineVoltageV: number | null): number | null {
  if (ctPrimaryA === null || lineVoltageV === null) return null;
  return (Math.sqrt(3) * lineVoltageV * ctPrimaryA) / 1000;
}

export function effectiveKwLimit(s: {
  maxKw: number | null;
  ctPrimaryA: number | null;
  lineVoltageV: number | null;
}): { limitKw: number; source: KwLimitSource } {
  if (s.maxKw !== null) return { limitKw: s.maxKw, source: "entered" };
  const derived = ctVoltageKw(s.ctPrimaryA, s.lineVoltageV);
  if (derived !== null) return { limitKw: derived, source: "ct_voltage" };
  return { limitKw: DEFAULT_MAX_KW, source: "default" };
}
