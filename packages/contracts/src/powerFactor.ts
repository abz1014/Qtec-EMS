/**
 * Power factor from energies (plan item F-3; owner OD-12 of 2026-12-14 and answers Q3 and Q4 of 2026-12-17). The one
 * place for the formulas.
 *
 * - Billing PF = kWh / sqrt(kWh² + lagging kvarh²) over the period. Leading kvarh gets no credit.
 * - Net PF = kWh / sqrt(kWh² + (lagging kvarh - leading kvarh)²), shown separately, for engineering.
 * - Several meters: their energies are added first, then the PF is calculated. PFs are never averaged.
 * - A missing energy gives no figure (null), never 1 and never 0. With no kWh there is no PF. Billing PF does not
 *   use leading kvarh, so only net PF needs it. This is an engineering default, not an owner decision. OD-11 (partial
 *   totals from the meters that have data) still stands: a caller leaves a meter without data out before calling and
 *   names it on screen.
 */

/**
 * The counter tag behind each energy. Which reactive counter is lagging and which is leading (owner answer Q4) is
 * still to be confirmed on the bench meter: change it here and nowhere else.
 */
export const PF_ENERGY_TAGS = {
  kwh: "e_act_del",
  laggingKvarh: "e_react_del",
  leadingKvarh: "e_react_rec",
} as const;

/** The energies of one meter, or of several added together, over one period (kWh and kvarh); null = missing. */
export interface PfEnergies {
  kwh: number | null;
  laggingKvarh: number | null;
  leadingKvarh: number | null;
}

/** Unrounded, 0 to 1; null = no figure. */
export interface PowerFactors {
  billing: number | null;
  net: number | null;
}

function checked(name: keyof PfEnergies, v: number | null): number | null {
  if (v !== null && !(Number.isFinite(v) && v >= 0))
    throw new RangeError(`${name} must be zero or more, got ${v}`);
  return v;
}

/**
 * The energies of several meters (or periods) added up. An energy that any of them is missing is null in the total,
 * and so is every energy of an empty list. Negative and non-finite amounts are refused (RangeError).
 */
export function addPfEnergies(parts: readonly PfEnergies[]): PfEnergies {
  const add = (name: keyof PfEnergies): number | null => {
    let sum: number | null = parts.length ? 0 : null;
    for (const p of parts) {
      const v = checked(name, p[name]);
      sum = sum === null || v === null ? null : sum + v;
    }
    return sum;
  };
  return {
    kwh: add("kwh"),
    laggingKvarh: add("laggingKvarh"),
    leadingKvarh: add("leadingKvarh"),
  };
}

/** Billing and net PF of the given meters or periods, from their added energies (see addPfEnergies). */
export function powerFactors(parts: readonly PfEnergies[]): PowerFactors {
  const { kwh, laggingKvarh, leadingKvarh } = addPfEnergies(parts);
  const pf = (kvarh: number | null): number | null =>
    kwh === null || kwh === 0 || kvarh === null
      ? null
      : kwh / Math.hypot(kwh, kvarh);
  return {
    billing: pf(laggingKvarh),
    net: pf(
      laggingKvarh === null || leadingKvarh === null
        ? null
        : laggingKvarh - leadingKvarh,
    ),
  };
}
