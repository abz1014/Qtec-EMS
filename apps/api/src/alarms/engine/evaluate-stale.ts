import type { Condition, EvalCtx, StaleRule } from './state';

/**
 * Values that stopped updating while the device is still online, or carry quality `1` (stale).
 * `*` looks at the newest sample of the device. Needs the 1 s tick: unchanged values are not re-sent.
 */
export function evaluateStale(rule: StaleRule, ctx: EvalCtx): Condition[] {
  const base = {
    level: 'on',
    setpoint: rule.maxAgeS,
    priority: rule.priority,
    direction: 'high' as const,
    tagKey: rule.tagKey === '*' ? null : rule.tagKey,
    phase: null,
  };
  const dev = ctx.device;
  if (!dev || dev.online !== true || !ctx.upstreamUp)
    return [{ ...base, status: 'unknown', value: null }];
  let t = 0;
  let qStale = false;
  if (rule.tagKey === '*') {
    t = dev.newestT;
    for (const s of dev.values.values()) if (s.q === 1) qStale = true;
  } else {
    const s = dev.values.get(rule.tagKey);
    if (s) {
      t = s.t;
      qStale = s.q === 1;
    }
  }
  if (t === 0) return [{ ...base, status: 'unknown', value: null }];
  const age = Math.max(0, (ctx.now - t) / 1000);
  const status = qStale || age > rule.maxAgeS ? 'violating' : 'ok';
  return [{ ...base, status, value: Math.round(age * 10) / 10 }];
}
