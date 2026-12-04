import type { Condition, EvalCtx, RocRule } from './state';
import { goodValue, phaseOfTag, tagFamily } from './derived';

/**
 * Rate of change over a sliding window: the latest reading against the lowest (rise) or highest (fall)
 * sample inside `windowS`. With no earlier sample the change is 0 (never raises on its own).
 */
export function evaluateRoc(rule: RocRule, ctx: EvalCtx): Condition[] {
  const base = {
    level: 'on',
    setpoint: rule.delta,
    priority: rule.priority,
    direction: 'high' as const,
    tagKey: rule.tagKey,
    phase: phaseOfTag(rule.tagKey),
    family: tagFamily(rule.tagKey),
  };
  if (!ctx.device || ctx.device.online === false)
    return [{ ...base, status: 'unknown', value: null }];
  const latest = goodValue(ctx.device, rule.tagKey);
  const buf = ctx.samples(rule.tagKey);
  if (latest === null || !buf) return [{ ...base, status: 'unknown', value: null }];
  const from = ctx.now - rule.windowS * 1000;
  let lo = latest;
  let hi = latest;
  for (let i = 0; i < buf.t.length; i++) {
    if (buf.t[i]! < from) continue;
    const v = buf.v[i]!;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const rise = latest - lo;
  const fall = hi - latest;
  const change =
    rule.direction === 'rise' ? rise : rule.direction === 'fall' ? fall : Math.max(rise, fall);
  const margin = rule.delta * 0.1;
  const status = change >= rule.delta ? 'violating' : change >= rule.delta - margin ? 'hold' : 'ok';
  return [{ ...base, status, value: Math.round(change * 1000) / 1000 }];
}
