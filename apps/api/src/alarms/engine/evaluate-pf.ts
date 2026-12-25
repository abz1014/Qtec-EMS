import type { Condition, DeviceInfo, EvalCtx, PfRule } from './state';
import { goodValue } from './derived';
import { deadbandWidth } from './evaluate-threshold';

export const PF_DEFAULT_DEADBAND = 0.02;

/** kW of a device from its `p_total` reading (null when unusable). */
export function totalKw(ctx: EvalCtx, info: DeviceInfo): number | null {
  const p = goodValue(ctx.device, 'p_total');
  return p === null ? null : p * (info.kwFactor ?? 1);
}

/**
 * Minimum power factor. `pf_total` is taken as a magnitude; `lagOnly` ignores a leading load (flag
 * `pf_total_lead`); `minLoadKw` gates out light load where the PF is meaningless.
 */
export function evaluatePf(rule: PfRule, ctx: EvalCtx): Condition[] {
  if (!rule.twoLevel) return [evaluateMin(rule, ctx, 'on', rule.min)];
  const alarm = evaluateMin(rule, ctx, 'lolo', rule.min);
  return rule.warnMin === undefined ? [alarm] : [alarm, evaluateMin(rule, ctx, 'lo', rule.warnMin)];
}

function evaluateMin(rule: PfRule, ctx: EvalCtx, level: string, min: number): Condition {
  const base = {
    level,
    setpoint: min,
    priority: rule.priority,
    direction: 'low' as const,
    tagKey: 'pf_total',
    phase: null,
    family: 'pf',
  };
  const raw = ctx.device && ctx.device.online !== false ? goodValue(ctx.device, 'pf_total') : null;
  if (raw === null) return { ...base, status: 'unknown', value: null };
  const value = Math.abs(raw);
  if (rule.lagOnly) {
    const lead = goodValue(ctx.device, 'pf_total_lead');
    if (lead !== null && lead >= 0.5) return { ...base, status: 'ok', value };
  }
  if (rule.minLoadKw !== undefined && rule.minLoadKw > 0) {
    const kw = totalKw(ctx, ctx.info);
    if (kw === null) return { ...base, status: 'unknown', value };
    if (Math.abs(kw) < rule.minLoadKw) return { ...base, status: 'ok', value };
  }
  const width = rule.deadband ? deadbandWidth(rule.deadband, min) : PF_DEFAULT_DEADBAND;
  const status = value < min ? 'violating' : value < min + width ? 'hold' : 'ok';
  return { ...base, status, value };
}
