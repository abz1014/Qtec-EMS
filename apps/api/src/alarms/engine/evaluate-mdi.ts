import { LIMIT_DEFAULTS } from '@qtech-ems/contracts';
import type { Condition, DemandMdiRule, EvalCtx } from './state';
import { extremeFor, goodValue } from './derived';
import { levelStatus } from './evaluate-threshold';

export const MDI_DEADBAND_POINTS = 2;
export const MDI_DEFAULTS = {
  tagKey: 'p_dmd_present',
  warnPct: LIMIT_DEFAULTS.mdiAlarmPct,
  highPct: 100,
} as const;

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
  const figure = extremeFor('high', rule.delayOnS > 0);
  let kw: number | null;
  if (ctx.sources) {
    // sum of every incomer: one offline or bad reading makes it unknown (a partial sum would understate the demand)
    kw = 0;
    for (const s of ctx.sources) {
      const v = s.device && s.device.online !== false ? goodValue(s.device, tag, figure) : null;
      if (v === null) {
        kw = null;
        break;
      }
      kw += v * (s.info.kwFactor ?? 1);
    }
  } else {
    const raw =
      ctx.device && ctx.device.online !== false ? goodValue(ctx.device, tag, figure) : null;
    kw = raw === null ? null : raw * (ctx.info.kwFactor ?? 1);
  }
  const pct =
    kw === null || mdi === null || mdi === undefined || !(mdi > 0)
      ? null
      : Math.round((kw / mdi) * 1000) / 10;
  return levels.map((l) => ({
    level: l.level,
    status: pct === null ? 'unknown' : levelStatus('high', pct, l.pct!, MDI_DEADBAND_POINTS),
    value: pct,
    setpoint: l.pct,
    priority: l.priority,
    direction: 'high',
    tagKey: tag,
    phase: null,
    family: 'demand',
  }));
}
