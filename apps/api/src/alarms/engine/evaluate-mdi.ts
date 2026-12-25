import { LIMIT_DEFAULTS } from '@qtech-ems/contracts';
import type { Condition, DemandMdiRule, EvalCtx } from './state';
import { extremeFor, goodValue, type Extreme } from './derived';
import { levelStatus } from './evaluate-threshold';

export const MDI_DEADBAND_POINTS = 2;
export const MDI_DEFAULTS = {
  tagKey: 'p_dmd_present',
  warnPct: LIMIT_DEFAULTS.mdiAlarmPct,
  highPct: 100,
} as const;

/** Demand in kW from the total meter, or the sum of every incomer; null when unknown. */
function demandKw(ctx: EvalCtx, tag: string, figure: Extreme): number | null {
  if (ctx.sources) {
    // sum of every incomer: one offline or bad reading makes it unknown (a partial sum would understate the demand)
    let kw = 0;
    for (const s of ctx.sources) {
      const v = s.device && s.device.online !== false ? goodValue(s.device, tag, figure) : null;
      if (v === null) return null;
      kw += v * (s.info.kwFactor ?? 1);
    }
    return kw;
  }
  const raw = ctx.device && ctx.device.online !== false ? goodValue(ctx.device, tag, figure) : null;
  return raw === null ? null : raw * (ctx.info.kwFactor ?? 1);
}

/**
 * Demand as a share of the contract MDI (`warn` and `high` levels). The host resolves a node scope to
 * its total meter; this evaluator only sees that meter's reading and `contractMdiKw`.
 */
export function evaluateMdi(rule: DemandMdiRule, ctx: EvalCtx): Condition[] {
  const tag = rule.tagKey ?? MDI_DEFAULTS.tagKey;
  const levels: { level: string; pct: number | null; priority: Condition['priority'] }[] = [];
  // a two-level rule without `warnPct` has its alarm level only
  if (!rule.twoLevel || rule.warnPct !== undefined)
    levels.push({
      level: 'warn',
      pct: rule.warnPct ?? ctx.info.mdiAlarmPct ?? MDI_DEFAULTS.warnPct,
      priority: rule.warnPriority ?? rule.priority,
    });
  if (rule.highPct !== undefined)
    levels.push({ level: 'high', pct: rule.highPct, priority: rule.highPriority ?? 'high' });
  const mdi = ctx.info.contractMdiKw;
  const pctOf = (figure: Extreme): number | null => {
    const kw = demandKw(ctx, tag, figure);
    return kw === null || mdi === null || mdi === undefined || !(mdi > 0)
      ? null
      : Math.round((kw / mdi) * 1000) / 10;
  };
  const pct = pctOf(extremeFor('high', rule.delayed?.on ?? rule.delayOnS > 0));
  // a rule with a clear delay clears only when the whole replayed minute was back (live: the same reading)
  const backPct = (rule.delayed?.off ?? rule.delayOffS > 0) ? pctOf('max') : pct;
  const statusOf = (limit: number): Condition['status'] => {
    if (pct === null || backPct === null) return 'unknown';
    if (levelStatus('high', pct, limit, MDI_DEADBAND_POINTS) === 'violating') return 'violating';
    return levelStatus('high', backPct, limit, MDI_DEADBAND_POINTS) === 'ok' ? 'ok' : 'hold';
  };
  return levels.map((l) => ({
    level: l.level,
    status: statusOf(l.pct!),
    value: pct,
    setpoint: l.pct,
    priority: l.priority,
    direction: 'high',
    tagKey: tag,
    phase: null,
    family: 'demand',
  }));
}
