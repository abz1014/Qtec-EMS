import type { AlarmDirection, AlarmKind, AlarmPriority } from '@qtech-ems/contracts';

/**
 * What one rule says about one meter right now.
 *  violating: beyond the limit.
 *  hold:      back inside the limit but within the hysteresis margin (neither raises nor clears).
 *  ok:        inside the limit by the margin.
 *  unknown:   no usable reading (never raises, never clears).
 */
export type ObservationStatus = 'violating' | 'hold' | 'ok' | 'unknown';

export interface Observation {
  /** `${kind}|${deviceId}` within one site ('' device = site-wide). */
  key: string;
  siteId: string;
  kind: AlarmKind;
  deviceId: string;
  ruleId: string;
  priority: AlarmPriority;
  raiseDelayS: number;
  clearDelayS: number;
  status: ObservationStatus;
  value: number | null;
  threshold: number | null;
  unit: string;
  tagKey: string | null;
  direction: AlarmDirection;
  detail: Record<string, unknown>;
}

export interface ActiveAlarm {
  id: string;
  peakValue: number | null;
  priority: AlarmPriority;
  direction: AlarmDirection;
}

export type EngineAction =
  | { type: 'open'; obs: Observation }
  | {
      type: 'touch';
      id: string;
      lastValue: number | null;
      peakValue: number | null;
      priority?: AlarmPriority;
    }
  | { type: 'clear'; id: string; lastValue: number | null };

/** The most extreme reading of a violation: lowest for "low", highest for "high". */
export function extreme(
  direction: AlarmDirection,
  current: number | null,
  value: number | null,
): number | null {
  if (direction === 'lost') return null;
  if (value === null) return current;
  if (current === null) return value;
  return direction === 'low' ? Math.min(current, value) : Math.max(current, value);
}

/**
 * Debounce state machine (no I/O). A condition must hold `raiseDelayS` before an alarm opens, and
 * the value must stay inside the limits by the hysteresis margin for `clearDelayS` before it clears.
 */
export class AlarmEngine {
  private readonly pending = new Map<string, number>();
  private readonly recovering = new Map<string, number>();

  step(
    now: number,
    observations: readonly Observation[],
    active: ReadonlyMap<string, ActiveAlarm>,
  ): EngineAction[] {
    const actions: EngineAction[] = [];
    const seen = new Set<string>();
    for (const o of observations) {
      seen.add(o.key);
      const a = active.get(o.key);
      if (!a) {
        this.recovering.delete(o.key);
        if (o.status !== 'violating') {
          this.pending.delete(o.key);
          continue;
        }
        const since = this.pending.get(o.key) ?? now;
        this.pending.set(o.key, since);
        if (now - since >= o.raiseDelayS * 1000) {
          this.pending.delete(o.key);
          actions.push({ type: 'open', obs: o });
        }
        continue;
      }
      this.pending.delete(o.key);
      if (o.status === 'unknown') continue;
      if (o.status === 'ok') {
        const since = this.recovering.get(o.key) ?? now;
        this.recovering.set(o.key, since);
        if (now - since >= o.clearDelayS * 1000) {
          this.recovering.delete(o.key);
          actions.push({ type: 'clear', id: a.id, lastValue: o.value });
          continue;
        }
      } else {
        this.recovering.delete(o.key);
      }
      const peak =
        o.status === 'violating' ? extreme(a.direction, a.peakValue, o.value) : a.peakValue;
      actions.push({
        type: 'touch',
        id: a.id,
        lastValue: o.value,
        peakValue: peak,
        ...(a.priority !== o.priority ? { priority: o.priority } : {}),
      });
    }
    // An active alarm whose rule was disabled/deleted or whose meter left the site: close it.
    for (const [key, a] of active) {
      if (!seen.has(key)) {
        this.recovering.delete(key);
        actions.push({ type: 'clear', id: a.id, lastValue: null });
      }
    }
    for (const k of [...this.pending.keys()]) if (!seen.has(k)) this.pending.delete(k);
    for (const k of [...this.recovering.keys()]) if (!seen.has(k)) this.recovering.delete(k);
    return actions;
  }
}
