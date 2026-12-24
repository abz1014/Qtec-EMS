/**
 * The limits readings are compared against ("Limits and targets"). One place for the built-in defaults and for
 * the order they are resolved in: the meter's own value (or an alarm rule's own value) wins, then the value the
 * site entered, then the built-in default. A value that was never entered is null.
 *
 * The tariff has no power factor limit field today. If one is added, it goes into `resolveLimit` for `pfAlarmMin`
 * (its place against the site value is an owner decision).
 */

/*
 * Levels (owner 2026-12-24): a quantity has a warning and an alarm level. The name of a value and of its stored
 * key says which one it is, so the other can be added next to it without renaming anything a site has saved.
 * Today each quantity has one level. It is the alarm level, except the frequency deviation of 0.5 Hz, which
 * N-12 makes the warning level (it still raises today's alarm).
 */

/** Built-in defaults, used when neither the meter nor the site gives a value. */
export const LIMIT_DEFAULTS = {
  vlnNominalV: 230,
  vllNominalV: 400,
  voltageAlarmPct: 10,
  vUnbalanceAlarmPct: 2,
  freqNominalHz: 50,
  freqWarnHz: 0.5,
  iUnbalanceAlarmPct: 10,
  pfAlarmMin: 0.9,
  mdiAlarmPct: 90,
} as const;

export type LimitName = keyof typeof LIMIT_DEFAULTS;
export const LIMIT_NAMES = Object.keys(LIMIT_DEFAULTS) as LimitName[];

/** The values the site entered (null = not entered). */
export type SiteLimits = Record<LimitName, number | null>;

/** app.site_setting key of each value (one `{"v": n}` per key). */
export const LIMIT_SETTING_KEYS: Record<LimitName, string> = {
  vlnNominalV: "voltage_nominal_ln_v",
  vllNominalV: "voltage_nominal_ll_v",
  voltageAlarmPct: "voltage_alarm_deviation_pct",
  vUnbalanceAlarmPct: "voltage_unbalance_alarm_pct",
  freqNominalHz: "frequency_nominal_hz",
  freqWarnHz: "frequency_warning_deviation_hz",
  iUnbalanceAlarmPct: "current_unbalance_alarm_pct",
  pfAlarmMin: "power_factor_alarm_min",
  mdiAlarmPct: "mdi_alarm_pct",
};

/** Bounds of an entered value: above 0 (or at least `min`) and at most `max`. */
export const LIMIT_BOUNDS: Record<LimitName, { min?: number; max: number }> = {
  vlnNominalV: { max: 100_000 },
  vllNominalV: { max: 100_000 },
  voltageAlarmPct: { max: 50 },
  vUnbalanceAlarmPct: { max: 100 },
  freqNominalHz: { max: 1000 },
  freqWarnHz: { max: 20 },
  iUnbalanceAlarmPct: { max: 100 },
  /** 0.5 is also the lowest threshold the Power Factor report accepts. */
  pfAlarmMin: { min: 0.5, max: 1 },
  mdiAlarmPct: { max: 1000 },
};

export type LimitSource = "meter" | "site" | "default";

export interface ResolvedLimit {
  value: number;
  source: LimitSource;
}

export const DEFAULT_NOT_SET_TEXT = "default, not set for this site";

/** meter's own value, else the site's, else the built-in default. */
export function resolveLimit(
  name: LimitName,
  site: Partial<SiteLimits> | null | undefined,
  meter?: number | null,
): ResolvedLimit {
  if (meter !== null && meter !== undefined) return { value: meter, source: "meter" };
  const s = site?.[name];
  if (s !== null && s !== undefined) return { value: s, source: "site" };
  return { value: LIMIT_DEFAULTS[name], source: "default" };
}
