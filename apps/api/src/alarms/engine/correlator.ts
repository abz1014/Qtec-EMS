import type { AlarmCategory } from '@qtech-ems/contracts';
import { maxPriority, type EnginePriority, type IncidentSnapshot, type RuleType } from './state';

export interface PickupInfo {
  /** Unique per occurrence (`key#episode`). */
  memberId: string;
  alarmKey: string;
  siteId: string;
  deviceId: string;
  category: AlarmCategory;
  ruleType: RuleType;
  ruleName: string;
  /** Tag family (`v_ln`), '' when none. */
  family: string;
  /** `lo` / `hi` for threshold-like conditions, '' otherwise. */
  dir: 'lo' | 'hi' | '';
  priority: EnginePriority;
  extreme: number | null;
  nominal?: number;
  unit?: string;
  now: number;
}

interface Incident {
  id: string;
  siteId: string;
  signature: string;
  category: AlarmCategory;
  ruleType: RuleType;
  ruleName: string;
  family: string;
  dir: 'lo' | 'hi' | '';
  nominal?: number;
  unit?: string;
  startedAt: number;
  endedAt: number | null;
  lastPickupAt: number;
  lastInactiveAt: number | null;
  maxPriority: EnginePriority;
  alarmCount: number;
  devices: Set<string>;
  members: Set<string>;
  active: Set<string>;
  alarmKeys: string[];
  extremes: Map<string, number>;
}

const FAMILY_LABEL: Record<string, string> = {
  v_ln: 'voltage',
  v_ll: 'line voltage',
  i: 'current',
  p: 'power',
  pf: 'power factor',
  freq: 'frequency',
  thd_v: 'voltage THD',
  thd_i: 'current THD',
  demand: 'demand',
  v_unbalance: 'voltage unbalance',
  i_unbalance: 'current unbalance',
  i_load_pct_max: 'load',
};

export const incidentSignature = (
  category: AlarmCategory,
  ruleType: RuleType,
  family: string,
  dir: string,
): string => [category, ruleType, family, dir].filter((p) => p !== '').join(':');

const meters = (n: number) => `${n} meter${n === 1 ? '' : 's'}`;
const num = (n: number) => String(Math.round(n * 100) / 100);

/** Generated title, e.g. "Low voltage on 6 meters (min 0.86 x nominal)". */
export function incidentTitle(i: {
  ruleType: RuleType;
  ruleName: string;
  family: string;
  dir: 'lo' | 'hi' | '';
  deviceCount: number;
  extreme: number | null;
  nominal?: number;
  unit?: string;
}): string {
  const on = `on ${meters(i.deviceCount)}`;
  const label = FAMILY_LABEL[i.family] ?? i.family;
  switch (i.ruleType) {
    case 'threshold':
    case 'derived_threshold': {
      const head =
        i.dir === 'lo'
          ? `Low ${label}`
          : i.dir === 'hi'
            ? `High ${label}`
            : `${label[0]!.toUpperCase()}${label.slice(1)} alarm`;
      let tail = '';
      if (i.extreme !== null) {
        const word = i.dir === 'lo' ? 'min' : 'max';
        tail =
          i.nominal !== undefined && i.nominal !== 0
            ? ` (${word} ${num(i.extreme / i.nominal)} × nominal)`
            : ` (${word} ${num(i.extreme)}${i.unit ? ' ' + i.unit : ''})`;
      }
      return `${head} ${on}${tail}`;
    }
    case 'comm_loss':
      return `Communication lost ${on}`;
    case 'stale':
      return `Stale values ${on}`;
    case 'pf_min':
      return `Low power factor ${on}`;
    case 'demand_mdi':
      return `Demand above contract MDI ${on}`;
    case 'rate_of_change':
      return `Rapid change in ${label} ${on}`;
    case 'data_health':
      return `Data health below limit ${on}`;
    case 'counter_reset':
      return `Counter reset ${on}`;
    default:
      return `${i.ruleName} ${on}`;
  }
}

export interface CorrelatorResult {
  incident: IncidentSnapshot;
  opened: boolean;
}

/** AD-B5 correlator: joins pick-ups of one signature inside W seconds; closes after Q quiet seconds. */
export class Correlator {
  private readonly open = new Map<string, Incident[]>();
  private readonly byMember = new Map<string, Incident>();
  private seq = 0;

  constructor(
    private windowS: number,
    private quietS: number,
    private readonly newId?: () => string,
  ) {}

  configure(windowS: number, quietS: number): void {
    this.windowS = windowS;
    this.quietS = quietS;
  }

  pickup(p: PickupInfo): CorrelatorResult {
    const sig = incidentSignature(p.category, p.ruleType, p.family, p.dir);
    const k = `${p.siteId}|${sig}`;
    const list = this.open.get(k) ?? [];
    let inc: Incident | undefined;
    for (let i = list.length - 1; i >= 0; i--) {
      if (p.now - list[i]!.lastPickupAt <= this.windowS * 1000) {
        inc = list[i];
        break;
      }
    }
    let opened = false;
    if (!inc) {
      opened = true;
      inc = {
        id: this.newId ? this.newId() : `inc-${++this.seq}`,
        siteId: p.siteId,
        signature: sig,
        category: p.category,
        ruleType: p.ruleType,
        ruleName: p.ruleName,
        family: p.family,
        dir: p.dir,
        ...(p.nominal !== undefined ? { nominal: p.nominal } : {}),
        ...(p.unit !== undefined ? { unit: p.unit } : {}),
        startedAt: p.now,
        endedAt: null,
        lastPickupAt: p.now,
        lastInactiveAt: null,
        maxPriority: p.priority,
        alarmCount: 0,
        devices: new Set(),
        members: new Set(),
        active: new Set(),
        alarmKeys: [],
        extremes: new Map(),
      };
      list.push(inc);
      this.open.set(k, list);
    }
    inc.lastPickupAt = p.now;
    inc.lastInactiveAt = null;
    if (!inc.members.has(p.memberId)) {
      inc.members.add(p.memberId);
      inc.alarmCount += 1;
      inc.alarmKeys.push(p.alarmKey);
    }
    inc.devices.add(p.deviceId);
    inc.active.add(p.memberId);
    inc.maxPriority = maxPriority(inc.maxPriority, p.priority);
    if (p.extreme !== null) inc.extremes.set(p.memberId, p.extreme);
    this.byMember.set(p.memberId, inc);
    return { incident: this.snapshot(inc), opened };
  }

  extreme(memberId: string, value: number): void {
    this.byMember.get(memberId)?.extremes.set(memberId, value);
  }

  /** A member returned to normal (or went inactive). */
  inactive(memberId: string, now: number): void {
    const inc = this.byMember.get(memberId);
    if (!inc) return;
    inc.active.delete(memberId);
    if (inc.active.size === 0) inc.lastInactiveAt = now;
  }

  /** A member re-armed without a new episode (not used for new pick-ups). */
  incidentOf(memberId: string): string | null {
    return this.byMember.get(memberId)?.id ?? null;
  }

  /**
   * Closes the incidents that have been quiet for Q seconds (`incident_quiet_s`, default 60).
   * The quiet period is deliberate (AD-B5, X3Q-P1-08): when the last alarm of an incident clears, the incident
   * stays open (`ended_at` NULL, "ongoing") for Q more seconds. A new pick-up of the same signature joins an open
   * incident only when it comes within `incident_window_s` of the incident's last pick-up; the quiet period keeps
   * the incident open but does not decide re-joining. On close `ended_at` is set to the moment the last alarm went inactive, not
   * to the close time, so the incident's duration does not include the quiet period.
   */
  tick(now: number): IncidentSnapshot[] {
    const closed: IncidentSnapshot[] = [];
    for (const [k, list] of this.open) {
      const keep: Incident[] = [];
      for (const inc of list) {
        if (
          inc.active.size === 0 &&
          inc.lastInactiveAt !== null &&
          now - inc.lastInactiveAt >= this.quietS * 1000
        ) {
          inc.endedAt = inc.lastInactiveAt;
          for (const m of inc.members) this.byMember.delete(m);
          closed.push(this.snapshot(inc));
        } else keep.push(inc);
      }
      if (keep.length) this.open.set(k, keep);
      else this.open.delete(k);
    }
    return closed;
  }

  openIncidents(): IncidentSnapshot[] {
    return [...this.open.values()].flat().map((i) => this.snapshot(i));
  }

  snapshot(inc: Incident): IncidentSnapshot {
    let ext: number | null = null;
    for (const v of inc.extremes.values())
      ext = ext === null ? v : inc.dir === 'lo' ? Math.min(ext, v) : Math.max(ext, v);
    return {
      id: inc.id,
      siteId: inc.siteId,
      signature: inc.signature,
      category: inc.category,
      title: incidentTitle({
        ruleType: inc.ruleType,
        ruleName: inc.ruleName,
        family: inc.family,
        dir: inc.dir,
        deviceCount: inc.devices.size,
        extreme: ext,
        ...(inc.nominal !== undefined ? { nominal: inc.nominal } : {}),
        ...(inc.unit !== undefined ? { unit: inc.unit } : {}),
      }),
      startedAt: inc.startedAt,
      endedAt: inc.endedAt,
      maxPriority: inc.maxPriority,
      alarmCount: inc.alarmCount,
      deviceCount: inc.devices.size,
      alarmKeys: [...inc.alarmKeys],
    };
  }
}
