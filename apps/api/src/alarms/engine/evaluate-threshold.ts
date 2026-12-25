import type {
  Condition,
  ConditionStatus,
  Deadband,
  DeviceCache,
  EnginePriority,
  EvalCtx,
  ThresholdLevelKey,
  ThresholdLevels,
  ThresholdRule,
  DerivedRule,
} from './state';
import {
  derivedValue,
  extremeFor,
  figureOf,
  goodSample,
  isUnbalance,
  phaseOfTag,
  type Extreme,
} from './derived';

export const LEVEL_DIRECTION: Record<ThresholdLevelKey, 'high' | 'low'> = {
  hihi: 'high',
  hi: 'high',
  lo: 'low',
  lolo: 'low',
};
const LEVEL_ORDER: ThresholdLevelKey[] = ['hihi', 'hi', 'lo', 'lolo'];

export function deadbandWidth(db: Deadband | undefined, setpoint: number): number {
  if (!db) return 0;
  if (db.abs !== undefined) return Math.abs(db.abs);
  if (db.pct !== undefined) return (Math.abs(setpoint) * db.pct) / 100;
  return 0;
}

/**
 * Position of a value against one setpoint. Pick-up needs the setpoint to be crossed; drop-out needs the
 * value to be back by the deadband; in between the state holds (neither raises nor clears).
 */
export function levelStatus(
  dir: 'high' | 'low',
  v: number,
  setpoint: number,
  width: number,
): Exclude<ConditionStatus, 'unknown'> {
  if (dir === 'high') return v > setpoint ? 'violating' : v > setpoint - width ? 'hold' : 'ok';
  return v < setpoint ? 'violating' : v < setpoint + width ? 'hold' : 'ok';
}

interface Reading {
  v: number;
  /** The minute's extremes (catch-up); a live reading repeats `v`. */
  min: number;
  max: number;
  tag: string | null;
}

/** The reading of one tag, null when it is unusable. */
function tagReading(dev: DeviceCache | undefined, tag: string): Reading | null {
  const s = goodSample(dev, tag);
  return s ? { v: s.v as number, min: figureOf(s, 'min'), max: figureOf(s, 'max'), tag } : null;
}

/** Evaluate every configured level against one or more readings; the furthest outside decides. */
export function evaluateLevels(
  levels: ThresholdLevels,
  deadband: Deadband | undefined,
  readings: Reading[],
  fallbackTag: string | null,
  family?: string,
  /** The rule has an on-delay (decides which figure of a replayed minute is checked). */
  delayed = false,
  /** The rule has a clear delay: an alarm clears only when the whole replayed minute was back. */
  clearDelayed = false,
): Condition[] {
  const out: Condition[] = [];
  for (const key of LEVEL_ORDER) {
    const cfg = levels[key];
    if (!cfg) continue;
    const dir = LEVEL_DIRECTION[key];
    const base = {
      level: key,
      setpoint: cfg.setpoint,
      priority: cfg.priority as EnginePriority,
      direction: dir,
      ...(family !== undefined ? { family } : {}),
    };
    if (readings.length === 0) {
      out.push({ ...base, status: 'unknown', value: null, tagKey: fallbackTag, phase: null });
      continue;
    }
    const width = deadbandWidth(deadband, cfg.setpoint);
    const figure = extremeFor(dir, delayed);
    let pick = readings[0]!;
    let status: ConditionStatus = 'ok';
    let score = -Infinity;
    for (const r of readings) {
      const raise = levelStatus(dir, r[figure], cfg.setpoint, width);
      const backFigure = !clearDelayed ? figure : dir === 'high' ? 'max' : 'min';
      const back = levelStatus(dir, r[backFigure], cfg.setpoint, width);
      const s = raise === 'violating' ? raise : back === 'ok' ? 'ok' : 'hold';
      const dist = dir === 'high' ? r[figure] - cfg.setpoint : cfg.setpoint - r[figure];
      const sc = s === 'violating' ? 2 + dist : s === 'hold' ? 1 + dist / 1e9 : dist / 1e9 - 1e-12;
      if (sc > score) {
        score = sc;
        pick = r;
        status = s;
      }
    }
    // any violating wins, then hold, then ok (already how the score orders them)
    out.push({
      ...base,
      status,
      value: pick[figure],
      tagKey: pick.tag,
      phase: pick.tag ? phaseOfTag(pick.tag) : null,
    });
  }
  return out;
}

const usable = (ctx: EvalCtx): boolean => !!ctx.device && ctx.device.online !== false;

export function evaluateThreshold(rule: ThresholdRule, ctx: EvalCtx): Condition[] {
  const readings: Reading[] = [];
  if (usable(ctx)) {
    for (const t of rule.phaseTagKeys ?? []) {
      const r = tagReading(ctx.device, t);
      if (r) readings.push(r);
    }
    if (readings.length === 0) {
      const r = tagReading(ctx.device, rule.tagKey);
      if (r) readings.push(r);
    }
  }
  return evaluateLevels(
    rule.levels,
    rule.deadband,
    readings,
    rule.tagKey,
    undefined,
    rule.delayed?.on ?? rule.delayOnS > 0,
    rule.delayed?.off ?? rule.delayOffS > 0,
  );
}

export function evaluateDerived(rule: DerivedRule, ctx: EvalCtx): Condition[] {
  const value = (extreme?: Extreme) =>
    usable(ctx) ? derivedValue(rule.metric, ctx.device, ctx.info, extreme) : null;
  const v = value();
  let r: Reading | null = null;
  if (v !== null)
    r = isUnbalance(rule.metric)
      ? { v, min: v, max: v, tag: null }
      : { v, min: value('min') ?? v, max: value('max') ?? v, tag: null };
  return evaluateLevels(
    rule.levels,
    rule.deadband,
    r ? [r] : [],
    null,
    rule.metric,
    rule.delayed?.on ?? rule.delayOnS > 0,
    rule.delayed?.off ?? rule.delayOffS > 0,
  );
}
