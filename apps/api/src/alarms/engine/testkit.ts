/** Test helpers for the engine specs (not imported by production code). */
import { AlarmEngineCore } from './engine';
import type { EngineCommand, EngineOutput, EngineRule, ThresholdRule, ValueDelta } from './state';

export const S = 1000;
export const T0 = 1_700_000_000_000;

export const rule = <T extends EngineRule['type']>(
  type: T,
  over: Partial<Extract<EngineRule, { type: T }>> & Record<string, unknown>,
): Extract<EngineRule, { type: T }> =>
  ({
    id: `r-${type}`,
    name: `rule ${type}`,
    enabled: true,
    category: 'power_quality',
    priority: 'high',
    siteId: 's1',
    deviceIds: ['m1'],
    delayOnS: 0,
    delayOffS: 0,
    type,
    ...over,
  }) as unknown as Extract<EngineRule, { type: T }>;

export const hiRule = (over: Partial<ThresholdRule> = {}): ThresholdRule =>
  rule('threshold', {
    id: 'hi',
    tagKey: 'v_an',
    levels: { hi: { setpoint: 100, priority: 'high' } },
    ...over,
  });

export const d = (
  deviceId: string,
  tagKey: string,
  v: number | null,
  q = 0,
  t?: number,
): ValueDelta => ({
  deviceId,
  tagKey,
  v,
  q,
  ...(t !== undefined ? { t } : {}),
});

export function engineWith(rules: EngineRule[], now = T0): AlarmEngineCore {
  const e = new AlarmEngineCore();
  e.setRules(rules, now);
  return e;
}

export const upserts = (o: EngineOutput) =>
  o.commands.filter((c): c is Extract<EngineCommand, { kind: 'upsert' }> => c.kind === 'upsert');
export const transitions = (o: EngineOutput): string[] =>
  upserts(o)
    .map((c) => c.transition?.kind)
    .filter((k): k is NonNullable<typeof k> => !!k);
export const incidents = (o: EngineOutput) =>
  o.commands.filter(
    (c): c is Extract<EngineCommand, { kind: 'incident' }> => c.kind === 'incident',
  );
