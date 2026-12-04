import type {
  Condition,
  ConditionStatus,
  Deadband,
  EnginePriority,
  EvalCtx,
  ThresholdLevelKey,
  ThresholdLevels,
  ThresholdRule,
  DerivedRule,
} from './state';
import { derivedValue, goodValue, phaseOfTag } from './derived';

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
  tag: string | null;
}

/** Evaluate every configured level against one or more readings; the furthest outside decides. */
export function evaluateLevels(
  levels: ThresholdLevels,
  deadband: Deadband | undefined,
  readings: Reading[],
  fallbackTag: string | null,
  family?: string,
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
    let pick = readings[0]!;
    let status: ConditionStatus = 'ok';
    let score = -Infinity;
    for (const r of readings) {
      const s = levelStatus(dir, r.v, cfg.setpoint, width);
      const dist = dir === 'high' ? r.v - cfg.setpoint : cfg.setpoint - r.v;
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
      value: pick.v,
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
      const v = goodValue(ctx.device, t);
      if (v !== null) readings.push({ v, tag: t });
    }
    if (readings.length === 0) {
      const v = goodValue(ctx.device, rule.tagKey);
      if (v !== null) readings.push({ v, tag: rule.tagKey });
    }
  }
  return evaluateLevels(rule.levels, rule.deadband, readings, rule.tagKey);
}

export function evaluateDerived(rule: DerivedRule, ctx: EvalCtx): Condition[] {
  const v = usable(ctx) ? derivedValue(rule.metric, ctx.device, ctx.info) : null;
  return evaluateLevels(
    rule.levels,
    rule.deadband,
    v === null ? [] : [{ v, tag: null }],
    null,
    rule.metric,
  );
}
