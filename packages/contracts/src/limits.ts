/**
 * The limits readings are compared against ("Limits and targets"). One place for the built-in defaults and for
 * the order they are resolved in: the meter's own value (or an alarm rule's own value) wins, then the value the
 * site entered, then the built-in default. A value that was never entered is null.
 *
 * The tariff has no power factor limit field today. If one is added, it goes into `resolveLimit` for `pfAlarmMin`
 * (its place against the site value is an owner decision).
 */

/*
 * Levels (owner 2026-12-24, N-12): a quantity has a warning and an alarm level. The name of a value and of its
 * stored key says which one it is. The unbalance limits have the alarm level only (N-12 gives one value).
 */

/** Built-in defaults, used when neither the meter nor the site gives a value. */
export const LIMIT_DEFAULTS = {
  vlnNominalV: 230,
  vllNominalV: 400,
  voltageWarnPct: 6,
  voltageAlarmPct: 10,
  vUnbalanceAlarmPct: 2,
  freqNominalHz: 50,
  freqWarnHz: 0.5,
  freqAlarmHz: 1,
  iUnbalanceAlarmPct: 10,
  thdVWarnPct: 5,
  thdVAlarmPct: 8,
  pfWarnMin: 0.92,
  pfAlarmMin: 0.9,
  mdiWarnPct: 85,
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
  voltageWarnPct: "voltage_warning_deviation_pct",
  voltageAlarmPct: "voltage_alarm_deviation_pct",
  vUnbalanceAlarmPct: "voltage_unbalance_alarm_pct",
  freqNominalHz: "frequency_nominal_hz",
  freqWarnHz: "frequency_warning_deviation_hz",
  freqAlarmHz: "frequency_alarm_deviation_hz",
  iUnbalanceAlarmPct: "current_unbalance_alarm_pct",
  thdVWarnPct: "thd_voltage_warning_pct",
  thdVAlarmPct: "thd_voltage_alarm_pct",
  pfWarnMin: "power_factor_warning_min",
  pfAlarmMin: "power_factor_alarm_min",
  mdiWarnPct: "mdi_warning_pct",
  mdiAlarmPct: "mdi_alarm_pct",
};

/** Bounds of an entered value: above 0 (or at least `min`) and at most `max`. */
export const LIMIT_BOUNDS: Record<LimitName, { min?: number; max: number }> = {
  vlnNominalV: { max: 100_000 },
  vllNominalV: { max: 100_000 },
  voltageWarnPct: { max: 50 },
  voltageAlarmPct: { max: 50 },
  vUnbalanceAlarmPct: { max: 100 },
  freqNominalHz: { max: 1000 },
  freqWarnHz: { max: 20 },
  freqAlarmHz: { max: 20 },
  iUnbalanceAlarmPct: { max: 100 },
  thdVWarnPct: { max: 100 },
  thdVAlarmPct: { max: 100 },
  pfWarnMin: { min: 0.5, max: 1 },
  /** 0.5 is also the lowest threshold the Power Factor report accepts. */
  pfAlarmMin: { min: 0.5, max: 1 },
  mdiWarnPct: { max: 1000 },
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
  if (meter !== null && meter !== undefined)
    return { value: meter, source: "meter" };
  const s = site?.[name];
  if (s !== null && s !== undefined) return { value: s, source: "site" };
  return { value: LIMIT_DEFAULTS[name], source: "default" };
}

/** Each warning with its alarm. The warning is the milder of the two: below a high limit, above a low one. */
export const LIMIT_PAIRS: readonly {
  warn: LimitName;
  alarm: LimitName;
  side: "high" | "low";
  what: string;
  unit: string;
}[] = [
  {
    warn: "voltageWarnPct",
    alarm: "voltageAlarmPct",
    side: "high",
    what: "voltage",
    unit: " %",
  },
  {
    warn: "freqWarnHz",
    alarm: "freqAlarmHz",
    side: "high",
    what: "frequency",
    unit: " Hz",
  },
  {
    warn: "thdVWarnPct",
    alarm: "thdVAlarmPct",
    side: "high",
    what: "voltage THD",
    unit: " %",
  },
  {
    warn: "pfWarnMin",
    alarm: "pfAlarmMin",
    side: "low",
    what: "power factor",
    unit: "",
  },
  {
    warn: "mdiWarnPct",
    alarm: "mdiAlarmPct",
    side: "high",
    what: "maximum demand",
    unit: " %",
  },
];

export interface LimitPairError {
  warn: LimitName;
  alarm: LimitName;
  text: string;
}

/**
 * The warnings a save would leave without effect: a warning that was entered and is not milder than its alarm (the
 * entered one, else the default). Only pairs with a changed value are looked at, so an old pair blocks nothing else.
 */
export function limitPairErrors(
  stored: Partial<SiteLimits>,
  patch: Partial<SiteLimits>,
): LimitPairError[] {
  const after = (n: LimitName) =>
    (patch[n] !== undefined ? patch[n] : stored[n]) ?? null;
  return LIMIT_PAIRS.flatMap(({ warn, alarm, side, what, unit }) => {
    const changed = [warn, alarm].some(
      (n) => patch[n] !== undefined && patch[n] !== (stored[n] ?? null),
    );
    const w = after(warn);
    if (!changed || w === null) return [];
    const a = after(alarm);
    const limit = a ?? LIMIT_DEFAULTS[alarm];
    if (side === "high" ? w < limit : w > limit) return [];
    const must = side === "high" ? "lower" : "higher";
    return [
      {
        warn,
        alarm,
        text: `The ${what} warning (${w}${unit}) must be ${must} than the ${what} alarm (${limit}${unit}${a === null ? ", the default" : ""}).`,
      },
    ];
  });
}

/**
 * The warnings the values in use leave without effect (also an old stored pair, or an alarm set stricter than the
 * default warning). Saving stays allowed; the screens say it. Voltage THD is left out: it raises no alarm yet.
 */
export function inactiveWarnings(site: Partial<SiteLimits>): LimitPairError[] {
  return LIMIT_PAIRS.filter((p) => p.warn !== "thdVWarnPct").flatMap(
    ({ warn, alarm, side, what, unit }) => {
      const w = site[warn] ?? LIMIT_DEFAULTS[warn];
      const a = site[alarm] ?? LIMIT_DEFAULTS[alarm];
      if (side === "high" ? w < a : w > a) return [];
      const dflt = (n: LimitName) => (site[n] == null ? ", the default" : "");
      const must = side === "high" ? "lower" : "higher";
      return [
        {
          warn,
          alarm,
          text: `No ${what} warning is active: the warning (${w}${unit}${dflt(warn)}) is not ${must} than the alarm (${a}${unit}${dflt(alarm)}).`,
        },
      ];
    },
  );
}
