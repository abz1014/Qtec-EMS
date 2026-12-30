import {
  LIMIT_DEFAULTS,
  ALARM_HYSTERESIS,
  ALARM_KIND_INFO,
  countAlarms,
  defaultAlarmRules,
  type AlarmDirection,
  type AlarmDto,
  type AlarmKind,
  type AlarmRule,
} from '@qtech-ems/contracts';
import { resetMockRuleDocs } from './alarmRuleDocs';
import * as engine from './engine';
import { PLANT } from './plants';

/**
 * Mock alarms: the same rules and debounce as the API's evaluator, driven by the mock live readings.
 * Push a meter's voltage out of range with `?mockFault=undervoltage:mtr-10` (or the demo panel on the
 * Active alarms page): a High alarm is raised after the raise delay, and cleared once it is restored.
 */
export const MOCK_SITE = 'site1';
const MIN = 60_000;

let rules: AlarmRule[] = [];
/** Optimistic-lock revision of each W5 rule (absent = 1): bumped by every PUT, checked by If-Match on DELETE. */
let ruleRevisions = new Map<string, number>();
let alarms: AlarmDto[] = [];
let pending = new Map<string, number>();
let recovering = new Map<string, number>();
let seq = 0;
let ready = false;
let timer: ReturnType<typeof setInterval> | undefined;

const iso = (t: number) => new Date(t).toISOString();

function make(
  over: Partial<AlarmDto> & Pick<AlarmDto, 'kind' | 'priority' | 'startedAt'>,
): AlarmDto {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    siteId: MOCK_SITE,
    ruleId: `mock-rule-${over.kind}`,
    deviceId: null,
    state: 'active',
    clearedAt: null,
    peakValue: null,
    lastValue: null,
    threshold: null,
    unit: ALARM_KIND_INFO[over.kind].unit,
    tagKey: null,
    direction: 'low',
    detail: {},
    acknowledgedAt: null,
    acknowledgedBy: null,
    ackNote: null,
    ...over,
  };
}

function init(): void {
  if (ready) return;
  ready = true;
  const now = Date.now();
  rules = defaultAlarmRules().map((r) => ({
    ...r,
    id: `mock-rule-${r.kind}`,
    siteId: MOCK_SITE,
    updatedAt: iso(now),
  }));
  alarms = [];
  // A meter that is not answering is a communication-loss alarm from the moment it stopped (stable on reload).
  for (const d of engine.snapshot().devices) {
    if (d.online) continue;
    const since = engine.offlineSinceOf(d.id) ?? now - 6 * 3_600_000;
    alarms.push(
      make({
        kind: 'comm_loss',
        priority: 'high',
        startedAt: iso(since),
        deviceId: d.id,
        direction: 'lost',
      }),
    );
  }
  // A little history so the Alarm history view has something real to show.
  const day = 86_400_000;
  alarms.push(
    make({
      kind: 'voltage_ln',
      priority: 'high',
      deviceId: 'mtr-11',
      startedAt: iso(now - day - 3 * 3_600_000),
      clearedAt: iso(now - day - 3 * 3_600_000 + 19 * MIN),
      state: 'cleared',
      peakValue: 203.4,
      lastValue: 229.1,
      threshold: 207,
      tagKey: 'v_bn',
      detail: { phase: 'L2', nominal: 230, tolPct: 10 },
      acknowledgedAt: iso(now - day - 3 * 3_600_000 + 4 * MIN),
      acknowledgedBy: 'operator',
      ackNote: 'Utility dip, no action needed.',
    }),
    make({
      kind: 'frequency',
      priority: 'medium',
      deviceId: 'mtr-12',
      startedAt: iso(now - 2 * day - 5 * 3_600_000),
      clearedAt: iso(now - 2 * day - 5 * 3_600_000 + 7 * MIN),
      state: 'cleared',
      peakValue: 49.31,
      lastValue: 49.96,
      threshold: 49.5,
      tagKey: 'freq',
      detail: { nominal: 50, tolHz: 0.5 },
    }),
    // N-12: a warning that passed the alarm limit, and the alarm that followed it
    ...(['warning', 'alarm'] as const).map((level) => {
      const start = now - 3 * day + (level === 'alarm' ? 6 * MIN : 0);
      return make({
        kind: 'voltage_ln',
        priority: 'high',
        deviceId: 'mtr-11',
        startedAt: iso(start),
        clearedAt: iso(level === 'alarm' ? start + 9 * MIN : now - 3 * day + 6 * MIN),
        state: 'cleared',
        direction: 'high',
        peakValue: level === 'alarm' ? 256.2 : 252.8,
        lastValue: level === 'alarm' ? 231.4 : 254.1,
        threshold: level === 'alarm' ? 253 : 243.8,
        tagKey: 'v_an',
        detail: {
          message: `Voltage L-N high (${level})`,
          ...(level === 'warning' ? { clearReason: 'raised_to_alarm' } : {}),
        },
        acknowledgedAt: iso(now - 3 * day + 20 * MIN),
        acknowledgedBy: 'operator',
      });
    }),
  );
  // a practice plant has other meters: no seeded alarm for one that does not exist
  alarms = alarms.filter((a) => a.deviceId === null || engine.getDevice(a.deviceId) !== null);
  // and its low power factor meter is in alarm from the start, not after the raise delay
  if (PLANT) {
    const min = LIMIT_DEFAULTS.pfAlarmMin;
    for (const m of PLANT.meters.filter((x) => x.online && x.pf < min))
      alarms.push(
        make({
          kind: 'power_factor',
          priority: 'low',
          deviceId: `mtr-${m.unit}`,
          startedAt: iso(now - 25 * MIN),
          peakValue: m.pf,
          lastValue: m.pf,
          threshold: min,
          tagKey: 'pf_total',
          detail: { min },
        }),
      );
  }
  alarms.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** Test helper: back to the seeded state. */
export function resetMockAlarms(): void {
  resetMockRuleDocs();
  ruleRevisions = new Map();
  ready = false;
  pending = new Map();
  recovering = new Map();
  seq = 0;
  init();
}

type Status = 'violating' | 'hold' | 'ok' | 'unknown';
interface Obs {
  status: Status;
  value: number | null;
  threshold: number | null;
  direction: AlarmDirection;
  tagKey: string | null;
  detail: Record<string, unknown>;
}
const UNKNOWN: Obs = {
  status: 'unknown',
  value: null,
  threshold: null,
  direction: 'low',
  tagKey: null,
  detail: {},
};

function band(v: number, lo: number, hi: number, m: number) {
  if (v < lo) return { status: 'violating' as const, direction: 'low' as const, threshold: lo };
  if (v > hi) return { status: 'violating' as const, direction: 'high' as const, threshold: hi };
  if (v < lo + m) return { status: 'hold' as const, direction: 'low' as const, threshold: lo };
  if (v > hi - m) return { status: 'hold' as const, direction: 'high' as const, threshold: hi };
  return { status: 'ok' as const, direction: 'low' as const, threshold: lo };
}

function observe(
  rule: AlarmRule,
  d: { online: boolean; values: Record<string, { v: number | null; q: number }> },
): Obs {
  const val = (k: string) => (d.values[k]?.q === 0 ? (d.values[k]?.v ?? null) : null);
  switch (rule.kind) {
    case 'comm_loss':
      return {
        ...UNKNOWN,
        status: d.online ? 'ok' : 'violating',
        direction: 'lost',
      };
    case 'voltage_ln': {
      if (!d.online) return UNKNOWN;
      const nominal = rule.params['nominalV'] ?? LIMIT_DEFAULTS.vlnNominalV;
      const tol = rule.params['tolPct'] ?? LIMIT_DEFAULTS.voltageAlarmPct;
      const lo = nominal * (1 - tol / 100);
      const hi = nominal * (1 + tol / 100);
      const m = (nominal * ALARM_HYSTERESIS.voltagePct) / 100;
      let best: Obs | null = null;
      let score = -1;
      let allOk = true;
      for (const [k, label] of [
        ['v_an', 'L1'],
        ['v_bn', 'L2'],
        ['v_cn', 'L3'],
      ] as const) {
        const v = val(k);
        if (v === null) continue;
        const b = band(v, lo, hi, m);
        if (b.status !== 'ok') allOk = false;
        const sc =
          b.status === 'violating' ? 2 + Math.abs(v - b.threshold) : b.status === 'hold' ? 1 : 0;
        if (sc > score) {
          score = sc;
          best = {
            status: b.status,
            value: v,
            threshold: b.threshold,
            direction: b.direction,
            tagKey: k,
            detail: { phase: label, nominal, tolPct: tol },
          };
        }
      }
      return best ? { ...best, status: allOk ? 'ok' : best.status } : UNKNOWN;
    }
    case 'frequency': {
      const v = d.online ? val('freq') : null;
      if (v === null) return UNKNOWN;
      const nominal = rule.params['nominalHz'] ?? LIMIT_DEFAULTS.freqNominalHz;
      const tol = rule.params['tolHz'] ?? LIMIT_DEFAULTS.freqWarnHz;
      const b = band(v, nominal - tol, nominal + tol, ALARM_HYSTERESIS.hz);
      return { ...b, value: v, tagKey: 'freq', detail: { nominal, tolHz: tol } };
    }
    case 'power_factor': {
      const raw = d.online ? val('pf_total') : null;
      if (raw === null) return UNKNOWN;
      const v = Math.abs(raw);
      const min = rule.params['min'] ?? LIMIT_DEFAULTS.pfAlarmMin;
      const status = v < min ? 'violating' : v < min + ALARM_HYSTERESIS.pf ? 'hold' : 'ok';
      return {
        status,
        value: v,
        threshold: min,
        direction: 'low',
        tagKey: 'pf_total',
        detail: { min },
      };
    }
    default:
      return UNKNOWN; // demand needs the contract MDI; the mock does not alarm on it
  }
}

/** One evaluation round (the API does this every 2 s). */
export function evaluateMockAlarms(now = Date.now()): void {
  init();
  const seen = new Set<string>();
  for (const d of engine.snapshot().devices) {
    for (const kind of ['voltage_ln', 'frequency', 'power_factor', 'comm_loss'] as AlarmKind[]) {
      const rule = rules.find((r) => r.kind === kind && r.scopeNodeId === null);
      const key = `${kind}|${d.id}`;
      const act = alarms.find(
        (a) => a.state === 'active' && a.kind === kind && a.deviceId === d.id,
      );
      if (!rule || !rule.enabled) continue; // handled below: an active alarm of a disabled rule closes
      seen.add(key);
      const o = observe(rule, d);
      if (!act) {
        recovering.delete(key);
        if (o.status !== 'violating') {
          pending.delete(key);
          continue;
        }
        const since = pending.get(key) ?? now;
        pending.set(key, since);
        if (now - since >= rule.raiseDelayS * 1000) {
          pending.delete(key);
          alarms.unshift(
            make({
              kind,
              priority: rule.priority,
              deviceId: d.id,
              startedAt: iso(now),
              peakValue: o.value,
              lastValue: o.value,
              threshold: o.threshold,
              tagKey: o.tagKey,
              direction: o.direction,
              detail: o.detail,
            }),
          );
        }
        continue;
      }
      pending.delete(key);
      if (o.status === 'unknown') continue;
      act.priority = rule.priority;
      if (o.status === 'ok') {
        const since = recovering.get(key) ?? now;
        recovering.set(key, since);
        act.lastValue = o.value;
        if (now - since >= rule.clearDelayS * 1000) {
          recovering.delete(key);
          act.state = 'cleared';
          act.clearedAt = iso(now);
        }
      } else {
        recovering.delete(key);
        act.lastValue = o.value;
        if (o.status === 'violating' && o.value !== null && act.direction !== 'lost')
          act.peakValue =
            act.peakValue === null
              ? o.value
              : act.direction === 'low'
                ? Math.min(act.peakValue, o.value)
                : Math.max(act.peakValue, o.value);
      }
    }
  }
  for (const a of alarms) {
    if (a.state === 'active' && !seen.has(`${a.kind}|${a.deviceId}`) && a.kind !== 'demand_mdi') {
      a.state = 'cleared';
      a.clearedAt = iso(now);
    }
  }
}

/** Starts the 2 s evaluation loop (once). */
export function startMockAlarms(): void {
  init();
  if (timer === undefined) timer = setInterval(() => evaluateMockAlarms(), 2000);
}

export const mockRules = (): AlarmRule[] => {
  init();
  return rules;
};
export const mockRuleRevision = (id: string): number => ruleRevisions.get(id) ?? 1;
export const bumpMockRuleRevision = (id: string): number => {
  const next = mockRuleRevision(id) + 1;
  ruleRevisions.set(id, next);
  return next;
};
export const setMockRules = (next: AlarmRule[]): void => {
  rules = next;
};
export const mockAlarms = (): AlarmDto[] => {
  init();
  return alarms;
};
export const activeMockAlarms = (): AlarmDto[] => {
  evaluateMockAlarms();
  return alarms.filter((a) => a.state === 'active');
};
export const mockCounts = () => countAlarms(alarms);
