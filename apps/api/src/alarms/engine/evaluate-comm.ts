import type { CommRule, Condition, EvalCtx } from './state';

/** Meter communication: the relay's online flag. Unknown while the live source itself is down. */
export function evaluateComm(rule: CommRule, ctx: EvalCtx): Condition[] {
  const online = ctx.device?.online ?? null;
  const status = !ctx.upstreamUp || online === null ? 'unknown' : online ? 'ok' : 'violating';
  return [
    {
      level: 'on',
      status,
      value: null,
      setpoint: null,
      priority: rule.priority,
      direction: 'none',
      tagKey: null,
      phase: null,
    },
  ];
}

/** Data health from the 5 minute scheduled check (percentage of expected samples present). */
export function evaluateHealth(
  rule: { priority: CommRule['priority']; minPct: number },
  deviceId: string,
  ctx: EvalCtx,
): Condition[] {
  const pct = ctx.health(deviceId);
  const status =
    pct === null || pct === undefined ? 'unknown' : pct < rule.minPct ? 'violating' : 'ok';
  return [
    {
      level: 'on',
      status,
      value: pct ?? null,
      setpoint: rule.minPct,
      priority: rule.priority,
      direction: 'low',
      tagKey: null,
      phase: null,
    },
  ];
}
