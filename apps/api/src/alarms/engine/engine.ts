/**
 * Alarm engine core (B1.7): the pure ISA-18.2-lite state machine of Plan B rev 3 (AD-B2 to AD-B5, M6).
 * No Nest, DB or I/O. The host (B1.10) feeds it value deltas, device status, clock ticks, scheduled
 * data-health results and collector events, and applies the returned commands and frames.
 *
 * One alarm instance per (rule, device, level). Every method takes `now` in epoch milliseconds.
 * (Named `AlarmEngineCore`; W5 keeps `alarms/engine.ts` until B1.10 retires it. Import explicit files.)
 */
import { ENERGY_HELD_TEXT } from '@qtech-ems/contracts';
import type { AlarmTransitionKind } from '@qtech-ems/contracts';
import { Correlator } from './correlator';
import { tagFamily } from './derived';
import { evaluateComm, evaluateHealth } from './evaluate-comm';
import { evaluateMdi } from './evaluate-mdi';
import { evaluatePf } from './evaluate-pf';
import { evaluateRoc } from './evaluate-roc';
import { evaluateStale } from './evaluate-stale';
import { evaluateDerived, evaluateThreshold } from './evaluate-threshold';
import {
  DEFAULT_ENGINE_SETTINGS,
  PRIORITY_ORDER,
  SHELVE_MAX_MS,
  emptyOutput,
  isActiveState,
  tagsOf,
  type AlarmCounts,
  type AlarmStateName,
  type Condition,
  type DeviceCache,
  type DeviceInfo,
  type EngineEvent,
  type EngineOutput,
  type EnginePriority,
  type EngineRule,
  type EngineSettings,
  type EvalCtx,
  type IncidentSnapshot,
  type InstanceSnapshot,
  type SystemCheck,
  type TransitionInfo,
  type ValueDelta,
} from './state';

interface Inst {
  key: string;
  unit: Unit;
  level: string;
  state: AlarmStateName;
  episode: number;
  occurrences: number;
  startedAt: number | null;
  lastPickupAt: number | null;
  clearedAt: number | null;
  priority: EnginePriority;
  setpoint: number | null;
  lastValue: number | null;
  tagKey: string | null;
  direction: 'high' | 'low' | 'none';
  extremeValue: number | null;
  extremePhase: string | null;
  extremeAt: number | null;
  lastExtremeEmit: number;
  shelvedUntil: number | null;
  suppressed: boolean;
  onSince: number | null;
  offSince: number | null;
  incidentId: string | null;
  family: string;
  /** Current counted contribution (for incremental header counters). */
  cPrio: EnginePriority | null;
  cUnacked: boolean;
  cShelved: boolean;
  /** Restored from a stored open alarm (stays set for its later episodes): somebody else is watching it. */
  carried: boolean;
}

interface Unit {
  id: string;
  rule: EngineRule;
  deviceId: string;
  /** Created on demand (system checks), not from a scope list. */
  lazy: boolean;
  /** In the current rule scope. */
  live: boolean;
  insts: Map<string, Inst>;
  /** State of a state-type system check (upstream down, paused, write failures, chattering). */
  sys: { active: boolean; value: number | null } | null;
  /** Alarm text instead of the rule name (the reason of a rule_unresolved notice). */
  label?: string;
  /** Carried on the snapshot, see `InstanceSnapshot.extra`. */
  extra?: Record<string, unknown>;
}

const EXTREME_EMIT_MS = 5000;
const CHATTER_WINDOW_MS = 60_000;
const NO_INFO: DeviceInfo = {};
const SYS_LINE_DOWN = 'sys.line_down';
/**
 * A data-health result covers the last hour (`windowMin` 60 of SystemHealthChecks) and runs every 5 min: an outage
 * can still lower the percentage of a meter for this long after the line came back. Until then the data-health
 * alarms of the line's meters are folded into one "Data gap after line outage" record (owner answer G3).
 */
const SYS_LINE_GAP = 'sys.line_gap';
export const LINE_GAP_KEEP_MS = 65 * 60_000;
const SYS_PARTIAL_READ = 'sys.partial_read';
const SYS_ENERGY_HELD = 'sys.energy_held';
const PARTIAL_READ_TEXT = 'Partial read: check the register map or meter template';
/** No acknowledgement is asked for the data-gap record: the line alarm is the one to answer. */
export const LINE_GAP_ACK_NOTE = 'no separate acknowledgement: see the line or gateway alarm';

/** A meter-offline message waits this long (owner answer G4); a meter leaves a data gap fold on the same time. */
export const COMM_HOLD_MS = 60_000;
/** Status changes kept per meter to work out its own data gap. */
const STATUS_LOG_MAX = 200;

/**
 * One ended outage whose data-health alarms are folded into one record. Each meter's own gap is worked out from its
 * status changes (live status and the collector's events) by one rule, see `ownGap`.
 */
interface Gap {
  devs: string[];
  from: number;
  to: number;
  /** Each meter's gap once its end is known: a flapping meter's later changes push the old ones off its log. */
  times: Map<string, { start: number; end: number }>;
  /** Meters that left the fold early: a full good hour, or lost again for longer than the message hold. */
  released: Set<string>;
}
/**
 * A collector start reports every multi-meter connection it has, within seconds. A down line a later start leaves out
 * (no start report of its own within this window of it) no longer exists: renamed or removed. Assumes ONE collector per
 * database (like the heartbeat row of migration 0022): with two, the other collector's start would end this one's lines.
 */
export const LINE_START_BURST_MS = 60_000;
/**
 * A collector that restarts says nothing about a line that was down: the line alarm stays (and its meters stay folded)
 * until a meter answers or the collector confirms with `line_down`. If neither happens within this time the line is
 * taken as up. Placeholder (3 cycles of the 60 s slow block); the owner sets the real value.
 */
export const LINE_START_GRACE_MS = 3 * 60_000;
const STATE_CHECKS: ReadonlySet<SystemCheck> = new Set([
  'upstream_down',
  'engine_paused',
  'write_failures',
  'chattering',
  'rule_unresolved',
  'line_down',
  'line_gap',
  'partial_read',
  'energy_held',
]);

const newGap = (devs: readonly string[], from: number, to: number): Gap => ({
  devs: [...devs],
  from,
  to,
  times: new Map(),
  released: new Set(),
});

/** Warning level -> the alarm level of the same limit. */
const ALARM_LEVEL_OF: Readonly<Record<string, string>> = { lo: 'lolo', hi: 'hihi', warn: 'high' };
const isWarning = (c: Condition): boolean => c.level in ALARM_LEVEL_OF;
/** Note of the dropout of a warning that became an alarm: the condition did not end. */
export const LEVEL_RAISED_NOTE = 'raised to alarm level';

const levelDir = (level: string): 'lo' | 'hi' | '' =>
  level === 'lo' || level === 'lolo' ? 'lo' : level === 'hi' || level === 'hihi' ? 'hi' : '';

/** Note of the dropout transition of an alarm whose rule (or whose meter's rule) went away: the condition did not end. */
export const RULE_REMOVED_NOTE = 'rule removed';
/** F-11: the alarm ended because its meter was replaced (`setReplacedDevices`). */
export const METER_REPLACED_NOTE = 'meter replaced';
/** Note of the dropout of an alarm found in an old recheck that was still on at its end (owner answers 161, 169). */
export const END_NOT_KNOWN_NOTE = 'end not known';

/** A two-level rule looks at the user rules' alarms, so those are decided first (no 0 s warning beside them). */
const userRulesFirst = (units: Iterable<Unit>): Unit[] =>
  [...units].sort((a, b) => Number(!!a.rule.twoLevel) - Number(!!b.rule.twoLevel));

export class AlarmEngineCore {
  private settings: EngineSettings;
  private readonly correlator: Correlator;

  private readonly rules = new Map<string, EngineRule>();
  private readonly units = new Map<string, Unit>();
  private readonly insts = new Map<string, Inst>();
  /** device -> tag -> evaluable units. Pseudo tags: `@online`, `@health`, `@counter_reset`, `@demand_peak_reset`. */
  private idx = new Map<string, Map<string, Unit[]>>();
  private timeUnits: Unit[] = [];
  private commUnits: Unit[] = [];
  private readonly attention = new Set<Unit>();
  private readonly shelved = new Set<Inst>();
  private rocMax = new Map<string, number>();
  private readonly roc = new Map<string, { t: number[]; v: number[] }>();

  private readonly live = new Map<string, DeviceCache>();
  private readonly info = new Map<string, DeviceInfo>();
  private readonly health = new Map<string, number | null>();
  private disabledDevices = new Set<string>();
  /** Switched-off meters that are the old one of a replacement. */
  private replacedDevices = new Set<string>();
  private upstreamUp = true;
  /** See `startMinuteReplay`. */
  private minuteReplay = false;
  /** When the live stream last came back (0: never lost). */
  private upstreamSince = 0;

  private readonly totals = { high: 0, medium: 0, low: 0, info: 0, unacked: 0, shelved: 0 };
  private lastCountsKey = '';
  private readonly rulePickups = new Map<string, number[]>();
  private readonly chattering = new Set<string>();
  private readonly seenEvents = new Set<string>();
  private readonly seenOrder: string[] = [];

  private curDevice = '';
  private readonly ctx: EvalCtx;

  /** `newIncidentId`: the host passes uuids (stored incidents have uuid keys); the default is for tests. */
  constructor(settings: Partial<EngineSettings> = {}, opts: { newIncidentId?: () => string } = {}) {
    this.settings = { ...DEFAULT_ENGINE_SETTINGS, ...settings };
    this.correlator = new Correlator(
      this.settings.incidentWindowS,
      this.settings.incidentQuietS,
      opts.newIncidentId,
    );
    this.ctx = {
      now: 0,
      device: undefined,
      info: NO_INFO,
      upstreamUp: true,
      samples: (tag) => this.roc.get(`${this.curDevice}|${tag}`),
      health: (id) => this.health.get(id),
    };
  }

  // ---------------------------------------------------------------- configuration

  configure(settings: Partial<EngineSettings>): void {
    this.settings = { ...this.settings, ...settings };
    this.correlator.configure(this.settings.incidentWindowS, this.settings.incidentQuietS);
  }

  setDeviceInfo(info: Readonly<Record<string, DeviceInfo>>): void {
    this.info.clear();
    for (const [k, v] of Object.entries(info)) this.info.set(k, v);
  }

  /** F-12a: connection id -> meters behind it, for every line the collector reports down. */
  private lines = new Map<string, string[]>();
  /** Lines whose collector restarted (`line_restored` with `start`): state unknown since this time, see `LINE_START_GRACE_MS`. */
  private lineUnknown = new Map<string, number>();
  /** When each down line went down, and every collector start report seen (connection, time). */
  private lineDownAt = new Map<string, number>();
  /** when the outage of a line first began (a confirming `line_down` after a collector restart does not move it) */
  private outageFrom = new Map<string, number>();
  private lineStarts: { c: string; t: number }[] = [];
  /** Meters of the lines that are down: their communication-lost alarms are folded into the line alarm (suppressed). */
  private lineDevs = new Set<string>();
  /** Outages that ended less than LINE_GAP_KEEP_MS ago: their meters' data-health alarms are folded (G3). */
  private gaps = new Map<string, Gap>();
  private gapDevs = new Set<string>();
  /** When each meter's status changed, oldest first. A lost live stream is not a change of the meter. */
  private statusLog = new Map<string, { t: number; online: boolean }[]>();
  /** Disabled or retired devices: their alarms are suppressed (excluded from counts, not closed). */
  setDisabledDevices(ids: Iterable<string>, now: number): EngineOutput {
    this.disabledDevices = new Set(ids);
    return this.reindexAndReconcile(now);
  }

  /**
   * F-11: the meters that are the old one of a replacement and are switched off (the host checks both). Their active
   * alarms end, also hidden ones: unacknowledged ones stay to be acknowledged, a shelf ends, the incident closes as
   * usual. Held readings are left: that energy still waits for a review.
   *
   * `reconcile: false` leaves the reconcile to what follows. Before `setRules` that is `setRules` itself. After the
   * restore at the start it is the line events: until then the engine does not know which lines are down, and a
   * reconcile would show the folded alarms of other meters.
   */
  setReplacedDevices(ids: Iterable<string>, now: number, reconcile = true): EngineOutput {
    const out = emptyOutput();
    const next = new Set(ids);
    if (next.size === 0 && this.replacedDevices.size === 0) return out;
    this.replacedDevices = next;
    for (const id of next) this.disabledDevices.add(id);
    for (const inst of [...this.insts.values()]) {
      if (!next.has(inst.unit.deviceId) || inst.unit.rule.id === SYS_ENERGY_HELD) continue;
      // what the meter was last told is over with it
      inst.unit.sys = null;
      inst.onSince = null;
      inst.offSince = null;
      if (!isActiveState(inst.state)) continue;
      if (inst.suppressed) {
        inst.suppressed = false;
        this.recount(inst);
        this.emit(out, inst, 'unsuppress', now, inst.lastValue);
      }
      if (inst.shelvedUntil !== null) {
        inst.shelvedUntil = null;
        this.shelved.delete(inst);
        this.recount(inst);
        this.emit(out, inst, 'unshelve', now, inst.lastValue);
      }
      this.dropout(inst, now, out, METER_REPLACED_NOTE);
    }
    if (reconcile) this.reindexAndReconcile(now, out);
    return this.finish(out);
  }

  /** Replace the rule set (user rules plus `buildSystemRules`). Existing instances are kept. */
  setRules(rules: readonly EngineRule[], now: number): EngineOutput {
    const out = emptyOutput();
    this.rules.clear();
    for (const r of rules) this.rules.set(r.id, r);
    const seen = new Set<string>();
    for (const r of rules) {
      for (const dev of r.deviceIds) {
        const id = `${r.id}|${dev}`;
        seen.add(id);
        let u = this.units.get(id);
        if (!u) {
          u = this.newUnit(id, r, dev, false);
          this.units.set(id, u);
        }
        u.rule = r;
        u.live = true;
        // one restored for a replaced meter is a listed unit again
        u.lazy = u.lazy && r.type === 'system';
      }
    }
    const rev = new Set<Unit>();
    for (const [id, u] of [...this.units]) {
      const rule = this.rules.get(u.rule.id);
      if (!rule) {
        this.removeUnit(u, now, out);
        continue;
      }
      u.rule = rule;
      if (u.lazy && rule.type === 'system') u.live = true;
      else if (!seen.has(id)) u.live = false;
    }
    this.reindexAndReconcile(now, out);
    // re-evaluate alarms that are active so rule edits (priority, setpoints) apply without waiting
    for (const inst of this.insts.values()) if (inst.state !== 'normal') rev.add(inst.unit);
    for (const u of rev) this.evalUnit(u, now, out);
    return this.finish(out);
  }

  /** Hydrate alarms read from the database at startup (call after `setRules`). */
  restore(snaps: readonly Partial<InstanceSnapshot>[], now: number): EngineOutput {
    const out = emptyOutput();
    for (const s of snaps) {
      if (!s.ruleId || s.deviceId === undefined || !s.level) continue;
      let u = this.units.get(`${s.ruleId}|${s.deviceId}`);
      if (!u) {
        const rule = this.rules.get(s.ruleId);
        // a replaced meter is in no rule any more: its stored alarm is taken over all the same, to be ended
        if (!rule || (rule.type !== 'system' && !this.replacedDevices.has(s.deviceId))) continue;
        u = this.lazyUnit(rule, s.deviceId);
        u.live = rule.type === 'system';
      }
      const inst = this.getInst(u, s.level);
      inst.carried = true;
      inst.state = s.state ?? 'normal';
      inst.episode = s.episode ?? inst.episode;
      inst.occurrences = s.occurrences ?? inst.occurrences;
      inst.startedAt = s.startedAt ?? null;
      inst.lastPickupAt = s.lastPickupAt ?? null;
      inst.clearedAt = s.clearedAt ?? null;
      inst.priority = s.priority ?? u.rule.priority;
      inst.setpoint = s.setpoint ?? null;
      inst.lastValue = s.lastValue ?? null;
      inst.tagKey = s.tagKey ?? null;
      inst.direction = s.direction ?? 'none';
      inst.extremeValue = s.extremeValue ?? null;
      inst.extremePhase = s.extremePhase ?? null;
      inst.extremeAt = s.extremeAt ?? null;
      if (
        s.ruleName &&
        (u.rule.id === SYS_LINE_GAP ||
          u.rule.id === SYS_PARTIAL_READ ||
          u.rule.id === SYS_ENERGY_HELD)
      )
        u.label = s.ruleName;
      inst.shelvedUntil = s.shelvedUntil ?? null;
      if (inst.shelvedUntil !== null) this.shelved.add(inst);
      // the stored flag is kept: the reconcile after the start (`reindexSuppression`) unsuppresses what no longer holds
      inst.suppressed = s.suppressed ?? this.isSuppressed(u);
      this.recount(inst);
      this.touchAttention(u);
    }
    void now;
    return this.finish(out);
  }

  // ---------------------------------------------------------------- inputs

  /**
   * For the catch-up core only: it replays stored minutes, and a minute with no usable reading proves nothing. A
   * delay that is still running then starts again, so it can never be completed by time nobody measured.
   */
  startMinuteReplay(): void {
    this.minuteReplay = true;
  }

  /** Value deltas from the relay (AD-B2 ingest path). */
  ingest(deltas: readonly ValueDelta[], now: number): EngineOutput {
    const out = emptyOutput();
    const touched = new Set<Unit>();
    for (const d of deltas) {
      let dev = this.live.get(d.deviceId);
      if (!dev) {
        dev = { online: null, values: new Map(), newestT: 0 };
        this.live.set(d.deviceId, dev);
      }
      const t = d.t ?? now;
      const prev = dev.values.get(d.tagKey);
      const prevGood = prev && prev.q === 0 && prev.v !== null ? prev.v : null;
      if (prev) {
        prev.v = d.v;
        prev.q = d.q;
        prev.t = t;
        prev.min = d.min;
        prev.max = d.max;
      } else dev.values.set(d.tagKey, { v: d.v, q: d.q, t, min: d.min, max: d.max });
      if (t > dev.newestT) dev.newestT = t;
      const tags = this.idx.get(d.deviceId);
      if (!tags) continue;
      if (d.q === 0 && d.v !== null && Number.isFinite(d.v)) {
        const rk = `${d.deviceId}|${d.tagKey}`;
        if (this.rocMax.has(rk)) this.pushRoc(rk, t, d.v, now);
        if (
          d.tagKey === 'p_dmd_peak' &&
          prevGood !== null &&
          prevGood > 0 &&
          d.v < prevGood * 0.5
        ) {
          for (const u of tags.get('@demand_peak_reset') ?? []) this.raiseEvent(u, t, d.v, out);
        }
      }
      const list = tags.get(d.tagKey);
      if (list) for (const u of list) touched.add(u);
      const any = tags.get('@any');
      if (any) for (const u of any) touched.add(u);
    }
    for (const u of userRulesFirst(touched)) this.evalUnit(u, now, out);
    return this.finish(out);
  }

  /**
   * Device online/offline from the relay. `streamLost`: the relay reports the meter offline only because it lost
   * the collector's stream, so nothing is known about the meter.
   */
  deviceStatus(deviceId: string, online: boolean, now: number, streamLost = false): EngineOutput {
    const out = emptyOutput();
    let dev = this.live.get(deviceId);
    const changed = dev?.online !== online;
    if (!dev) {
      dev = { online, values: new Map(), newestT: 0 };
      this.live.set(deviceId, dev);
    } else dev.online = online;
    // a meter of a down line answers again: the line is up, whatever the collector's event says or lost
    if (online)
      for (const [conn, ds] of [...this.lines])
        if (ds.includes(deviceId)) this.setLine(conn, null, now, out, true);
    if (changed && (online || !streamLost)) {
      this.noteStatus(deviceId, online, now);
      this.followGaps(deviceId, now, out);
    }
    for (const u of this.idx.get(deviceId)?.get('@online') ?? []) this.evalUnit(u, now, out);
    return this.finish(out);
  }

  /** The live data source (relay upstream) went down or came back. */
  setUpstream(up: boolean, now: number): EngineOutput {
    const out = emptyOutput();
    if (up && !this.upstreamUp) this.upstreamSince = now;
    this.upstreamUp = up;
    this.setSystemState('upstream_down', '', !up, now, out);
    for (const u of this.commUnits) this.evalUnit(u, now, out);
    return this.finish(out);
  }

  setEnginePaused(paused: boolean, now: number): EngineOutput {
    const out = emptyOutput();
    this.setSystemState('engine_paused', '', paused, now, out);
    return this.finish(out);
  }

  /**
   * A rule that needs meters (demand) resolved none: raises or clears one info alarm per rule id. `reason` becomes the
   * text of the alarm (for example `Pinned meter "m2" is retired`); without it the alarm keeps the generic name.
   */
  setRuleUnresolved(
    ruleId: string,
    unresolved: boolean,
    now: number,
    reason?: string,
  ): EngineOutput {
    const out = emptyOutput();
    const rule = this.sysRule('rule_unresolved');
    // alarms already active before this call: when their text changes they are re-stored and re-published
    let renamed: Inst[] = [];
    if (rule) {
      // the text follows the current reason: a changed reason replaces it, none (or a resolved rule) resets it
      const before = this.units.get(`${rule.id}|${ruleId}`);
      const next =
        unresolved && reason !== undefined
          ? reason.charAt(0).toUpperCase() + reason.slice(1)
          : undefined;
      if (before && before.label !== next) {
        renamed = [...before.insts.values()].filter((i) => isActiveState(i.state));
      }
      if (next !== undefined) this.lazyUnit(rule, ruleId).label = next;
      else if (before) delete before.label;
    }
    this.setSystemState('rule_unresolved', ruleId, unresolved, now, out);
    if (unresolved) {
      for (const inst of renamed) {
        if (!isActiveState(inst.state)) continue;
        const alarm = this.snap(inst);
        out.commands.push({ kind: 'upsert', instance: alarm, transition: null });
        out.frames.push({ type: 'alarm', transition: 'update', alarm });
      }
    }
    return this.finish(out);
  }

  /** N-42: `waiting` = meter -> its energy jumps that wait for a review (never 0); one alarm per meter. */
  heldReadings(waiting: ReadonlyMap<string, number>, now: number): EngineOutput {
    const out = emptyOutput();
    const rule = this.sysRule('energy_held');
    if (!rule) return out;
    for (const s of this.snapshots())
      if (s.ruleId === SYS_ENERGY_HELD && isActiveState(s.state) && !waiting.has(s.deviceId))
        this.setSystemState('energy_held', s.deviceId, false, now, out);
    for (const [deviceId, n] of waiting) {
      const u = this.lazyUnit(rule, deviceId);
      const label = `${ENERGY_HELD_TEXT}: ${n} waiting`;
      // an alarm already out keeps its row; only its text changes, so it is stored and published again
      const active = [...u.insts.values()].filter((i) => isActiveState(i.state));
      // a retired meter's alarm is not written; the text follows once the meter is back
      if (active.some((i) => i.suppressed)) continue;
      const renamed = u.label === label ? [] : active;
      u.label = label;
      this.setSystemState('energy_held', deviceId, true, now, out);
      for (const inst of renamed) {
        const alarm = this.snap(inst);
        out.commands.push({ kind: 'upsert', instance: alarm, transition: null });
        out.frames.push({ type: 'alarm', transition: 'update', alarm });
      }
    }
    return this.finish(out);
  }

  setWriteFailures(failing: boolean, now: number, count: number | null = null): EngineOutput {
    const out = emptyOutput();
    this.setSystemState('write_failures', '', failing, now, out, count);
    return this.finish(out);
  }

  /**
   * For an old recheck window only: nothing watches what it found once it ends, so every alarm still on is closed
   * at `at` and noted "end not known". A later alarm of the same kind is then a record of its own. Alarms that were
   * restored are left: those are the ones open now.
   */
  endFoundAlarms(at: number): EngineOutput {
    const out = emptyOutput();
    for (const inst of [...this.insts.values()])
      if (!inst.carried && isActiveState(inst.state))
        this.dropout(inst, at, out, END_NOT_KNOWN_NOTE);
    return this.finish(out);
  }

  /** 1 s tick: delays, stale, rate-of-change windows, shelve expiry, incident close, chatter reset. */
  tick(now: number): EngineOutput {
    const out = emptyOutput();
    for (const [conn, since] of [...this.lineUnknown])
      if (now - since >= LINE_START_GRACE_MS) this.setLine(conn, null, now, out);
    for (const [conn, g] of [...this.gaps])
      if (now - g.to >= LINE_GAP_KEEP_MS) this.dropGap(conn, now, out);
    this.releaseLost(now, out);
    this.lineStarts = this.lineStarts.filter((o) => now - o.t < 24 * 3600_000);
    for (const [conn, downAt] of [...this.lineDownAt]) {
      const left = this.lineStarts.some(
        (o) =>
          o.c !== conn &&
          o.t > downAt &&
          now - o.t >= LINE_START_BURST_MS && // the burst of start reports is complete
          !this.lineStarts.some((m) => m.c === conn && Math.abs(m.t - o.t) <= LINE_START_BURST_MS),
      );
      if (left) this.setLine(conn, null, now, out);
    }
    const todo = new Set<Unit>(this.timeUnits);
    for (const u of this.attention) todo.add(u);
    for (const u of userRulesFirst(todo)) this.evalUnit(u, now, out);
    for (const inst of [...this.shelved]) {
      if (inst.shelvedUntil !== null && inst.shelvedUntil <= now) {
        inst.shelvedUntil = null;
        this.shelved.delete(inst);
        this.recount(inst);
        this.emit(out, inst, 'unshelve', now, inst.lastValue);
      }
    }
    for (const ruleId of [...this.chattering]) {
      const arr = this.prunePickups(ruleId, now);
      if (arr.length <= this.settings.chatterMaxPerMin) {
        this.chattering.delete(ruleId);
        this.setSystemState('chattering', ruleId, false, now, out);
      }
    }
    for (const inc of this.correlator.tick(now))
      out.commands.push({ kind: 'incident', op: 'close', incident: inc });
    return this.finish(out);
  }

  /** 5 min scheduled data-health results (percentage of expected samples). */
  dataHealth(
    results: readonly { deviceId: string; pct: number | null }[],
    now: number,
  ): EngineOutput {
    const out = emptyOutput();
    for (const r of results) {
      this.health.set(r.deviceId, r.pct);
      this.releaseGoodHour(r.deviceId, r.pct, now, out);
      for (const u of this.idx.get(r.deviceId)?.get('@health') ?? []) this.evalUnit(u, now, out);
    }
    this.refreshGaps(now, out);
    return this.finish(out);
  }

  /** 30 s event poll: collector events (`counter_reset`, `watchdog_restart`, `service_stop`, `line_down`, `line_restored`). */
  events(records: readonly EngineEvent[], now: number): EngineOutput {
    const out = emptyOutput();
    let statusChanged = false;
    for (const e of records) {
      const dk = `${e.kind}:${e.id}`;
      if (this.seenEvents.has(dk)) continue;
      this.seenEvents.add(dk);
      this.seenOrder.push(dk);
      if (this.seenOrder.length > 5000) this.seenEvents.delete(this.seenOrder.shift()!);
      if (e.kind === 'counter_reset' && e.deviceId) {
        for (const u of this.idx.get(e.deviceId)?.get('@counter_reset') ?? [])
          this.raiseEvent(u, e.time, null, out);
      } else if ((e.kind === 'comm_restored' || e.kind === 'comm_fail') && e.deviceId) {
        this.noteStatus(e.deviceId, e.kind === 'comm_restored', e.time);
        statusChanged = true;
      } else if ((e.kind === 'partial_read' || e.kind === 'partial_read_restored') && e.deviceId) {
        this.partialRead(e.deviceId, e.kind === 'partial_read', e.detail, now, out);
      } else if (e.kind === 'watchdog_restart') {
        this.eventSystem('collector_restart', e.time, out);
      } else if (e.kind === 'service_stop') {
        this.eventSystem('collector_stop', e.time, out);
      } else if (e.kind === 'line_down' || e.kind === 'line_restored') {
        // one alarm per connection (its id is the source); it clears when the collector reports the line restored
        const d = e.detail as { connection?: unknown; devices?: unknown } | null | undefined;
        const conn = d?.connection;
        const started = (d as { start?: unknown } | null | undefined)?.start === true;
        if (typeof conn === 'string' && conn !== '' && e.kind === 'line_restored' && started) {
          // the collector restarted: unknown, not restored. An open line alarm stays until it is confirmed or times out
          this.lineStarts.push({ c: conn, t: e.time });
          if (this.lines.has(conn)) this.lineUnknown.set(conn, e.time);
        } else if (typeof conn === 'string' && conn !== '') {
          const devices = Array.isArray(d?.devices)
            ? d.devices.filter((x): x is string => typeof x === 'string')
            : [];
          this.setLine(
            conn,
            e.kind === 'line_down' ? devices : null,
            e.time,
            out,
            e.kind === 'line_restored',
          );
        }
      }
    }
    // after all of them: a loss and its return in one batch are judged together
    if (statusChanged) {
      this.releaseLost(now, out);
      this.refreshGaps(now, out);
    }
    return this.finish(out);
  }

  /** G2: one state alarm per meter; the collector says when it starts and when every group reads again. */
  private partialRead(
    deviceId: string,
    active: boolean,
    detail: unknown,
    now: number,
    out: EngineOutput,
  ): void {
    const rule = this.sysRule('partial_read');
    if (!rule) return;
    let renamed: Inst[] = [];
    if (active) {
      const blocks = (detail as { blocks?: unknown } | null | undefined)?.blocks;
      const names = Array.isArray(blocks) ? blocks.filter((x) => typeof x === 'string') : [];
      const label =
        names.length > 0 ? `${PARTIAL_READ_TEXT} (${names.join(', ')})` : PARTIAL_READ_TEXT;
      const u = this.lazyUnit(rule, deviceId);
      if (u.label !== label) renamed = [...u.insts.values()].filter((i) => isActiveState(i.state));
      u.label = label;
    }
    this.setSystemState('partial_read', deviceId, active, now, out);
    // other blocks fail now than the open warning names
    for (const inst of renamed) this.emitUpdate(out, inst);
  }

  // ---------------------------------------------------------------- operator actions

  /** Ack: `active_unacked` -> `active_acked`; `rtn_unacked` -> `normal`. Returns false when nothing to ack. */
  ack(
    key: string,
    now: number,
    actorId: string | null = null,
    note: string | null = null,
  ): EngineOutput & { ok: boolean } {
    const out = emptyOutput();
    const inst = this.insts.get(key);
    let ok = false;
    if (inst && (inst.state === 'active_unacked' || inst.state === 'rtn_unacked')) {
      inst.state = inst.state === 'active_unacked' ? 'active_acked' : 'normal';
      this.recount(inst);
      this.emit(out, inst, 'ack', now, inst.lastValue, actorId, note);
      this.gc(inst);
      ok = true;
    }
    return { ...this.finish(out), ok };
  }

  /** Shelve an active or unacknowledged alarm, up to 24 h. */
  shelve(
    key: string,
    minutes: number,
    now: number,
    actorId: string | null = null,
    note: string | null = null,
  ): EngineOutput & { ok: boolean } {
    const out = emptyOutput();
    const inst = this.insts.get(key);
    let ok = false;
    if (inst && inst.state !== 'normal' && !inst.suppressed) {
      inst.shelvedUntil = now + Math.min(Math.max(minutes, 0) * 60_000, SHELVE_MAX_MS);
      this.shelved.add(inst);
      this.recount(inst);
      this.emit(out, inst, 'shelve', now, inst.lastValue, actorId, note);
      ok = true;
    }
    return { ...this.finish(out), ok };
  }

  unshelve(
    key: string,
    now: number,
    actorId: string | null = null,
  ): EngineOutput & { ok: boolean } {
    const out = emptyOutput();
    const inst = this.insts.get(key);
    let ok = false;
    if (inst && inst.shelvedUntil !== null) {
      inst.shelvedUntil = null;
      this.shelved.delete(inst);
      this.recount(inst);
      this.emit(out, inst, 'unshelve', now, inst.lastValue, actorId);
      ok = true;
    }
    return { ...this.finish(out), ok };
  }

  // ---------------------------------------------------------------- queries

  counts(): AlarmCounts {
    return { ...this.totals };
  }
  snapshot(key: string): InstanceSnapshot | undefined {
    const i = this.insts.get(key);
    return i ? this.snap(i) : undefined;
  }
  snapshots(): InstanceSnapshot[] {
    return [...this.insts.values()].map((i) => this.snap(i));
  }
  openIncidents(): IncidentSnapshot[] {
    return this.correlator.openIncidents();
  }

  // ---------------------------------------------------------------- units and indexes

  private newUnit(id: string, rule: EngineRule, deviceId: string, lazy: boolean): Unit {
    return { id, rule, deviceId, lazy, live: true, insts: new Map(), sys: null };
  }

  private lazyUnit(rule: EngineRule, source: string): Unit {
    const id = `${rule.id}|${source}`;
    let u = this.units.get(id);
    if (!u) {
      u = this.newUnit(id, rule, source, true);
      this.units.set(id, u);
    }
    return u;
  }

  private removeUnit(u: Unit, now: number, out: EngineOutput): void {
    for (const inst of [...u.insts.values()]) {
      if (inst.state !== 'normal') {
        inst.state = 'normal';
        inst.clearedAt = now;
        this.correlator.inactive(`${inst.key}#${inst.episode}`, now);
        inst.shelvedUntil = null;
        this.shelved.delete(inst);
        this.recount(inst);
        this.emit(out, inst, 'dropout', now, inst.lastValue, null, RULE_REMOVED_NOTE);
      }
      this.recountGone(inst);
      this.insts.delete(inst.key);
    }
    this.attention.delete(u);
    this.units.delete(u.id);
  }

  private isSuppressed(u: Unit): boolean {
    return (
      !u.live ||
      !u.rule.enabled ||
      // a held reading of a replaced meter is still shown (A2)
      (this.disabledDevices.has(u.deviceId) &&
        !(u.rule.id === SYS_ENERGY_HELD && this.replacedDevices.has(u.deviceId))) ||
      // a silent meter also starves its data-health check (< 90 % of samples): one line alarm instead of N
      ((u.rule.type === 'comm_loss' || u.rule.type === 'data_health') &&
        this.lineDevs.has(u.deviceId)) ||
      // G3: after the outage, the data gap it left is one record per line, not one alarm per meter
      (u.rule.type === 'data_health' &&
        this.gapDevs.has(u.deviceId) &&
        this.rules.get(SYS_LINE_GAP)?.enabled !== false)
    );
  }

  /** A replaced meter's ended alarm stays in sight, so that it can be acknowledged. */
  private isHidden(inst: Inst): boolean {
    if (this.replacedDevices.has(inst.unit.deviceId) && !isActiveState(inst.state)) return false;
    return this.isSuppressed(inst.unit);
  }

  private reindexAndReconcile(now: number, outIn?: EngineOutput): EngineOutput {
    const out = outIn ?? emptyOutput();
    const idx = new Map<string, Map<string, Unit[]>>();
    const timeUnits: Unit[] = [];
    const commUnits: Unit[] = [];
    const rocMax = new Map<string, number>();
    for (const u of this.units.values()) {
      if (this.isSuppressed(u) || u.lazy) continue;
      const tags = tagsOf(u.rule);
      const sources =
        u.rule.type === 'demand_mdi' && u.rule.sumDeviceIds
          ? [...new Set([u.deviceId, ...u.rule.sumDeviceIds])]
          : [u.deviceId];
      for (const dev of sources) {
        let m = idx.get(dev);
        if (!m) {
          m = new Map();
          idx.set(dev, m);
        }
        for (const tag of tags) {
          const l = m.get(tag);
          if (l) l.push(u);
          else m.set(tag, [u]);
        }
      }
      if (u.rule.type === 'stale') timeUnits.push(u);
      if (u.rule.type === 'comm_loss') commUnits.push(u);
      if (u.rule.type === 'rate_of_change') {
        const k = `${u.deviceId}|${u.rule.tagKey}`;
        rocMax.set(k, Math.max(rocMax.get(k) ?? 0, u.rule.windowS * 1000));
      }
    }
    this.idx = idx;
    this.timeUnits = timeUnits;
    this.commUnits = commUnits;
    this.rocMax = rocMax;
    for (const k of [...this.roc.keys()]) if (!rocMax.has(k)) this.roc.delete(k);
    for (const inst of this.insts.values()) {
      const want = this.isHidden(inst);
      if (inst.suppressed === want) continue;
      inst.suppressed = want;
      if (want) {
        inst.onSince = null;
        inst.offSince = null;
      }
      this.recount(inst);
      if (inst.state !== 'normal')
        this.emit(out, inst, want ? 'suppress' : 'unsuppress', now, inst.lastValue);
      this.touchAttention(inst.unit);
    }
    return outIn ? out : this.finish(out);
  }

  // ---------------------------------------------------------------- evaluation

  private evalUnit(u: Unit, now: number, out: EngineOutput): void {
    if (this.isSuppressed(u)) return;
    const ctx = this.ctx;
    ctx.now = now;
    ctx.device = this.live.get(u.deviceId);
    ctx.info = this.info.get(u.deviceId) ?? NO_INFO;
    ctx.sources =
      u.rule.type === 'demand_mdi' && u.rule.sumDeviceIds
        ? u.rule.sumDeviceIds.map((id) => ({
            device: this.live.get(id),
            info: this.info.get(id) ?? NO_INFO,
          }))
        : undefined;
    ctx.upstreamUp = this.upstreamUp;
    this.curDevice = u.deviceId;
    const r = u.rule;
    let conds: Condition[];
    switch (r.type) {
      case 'threshold':
        conds = evaluateThreshold(r, ctx);
        break;
      case 'derived_threshold':
        conds = evaluateDerived(r, ctx);
        break;
      case 'rate_of_change':
        conds = evaluateRoc(r, ctx);
        break;
      case 'stale':
        conds = evaluateStale(r, ctx);
        break;
      case 'comm_loss':
        conds = evaluateComm(r, ctx);
        break;
      case 'data_health':
        conds = evaluateHealth(r, u.deviceId, ctx);
        break;
      case 'pf_min':
        conds = evaluatePf(r, ctx);
        break;
      case 'demand_mdi':
        conds = evaluateMdi(r, ctx);
        break;
      case 'system':
        conds = u.sys ? [this.sysCond(u, u.sys.active, u.sys.value)] : [];
        break;
      default:
        conds = [];
    }
    const was = this.activeLevels(u);
    this.stepLevels(u, conds, now, out);
    this.touchAttention(u);
    // a built-in level may wait for this rule's alarm: look at it again when that starts or ends
    if (!r.twoLevel && this.activeLevels(u) !== was) this.evalWaiting(u, now, out);
  }

  /**
   * Steps every level of a unit. For a `twoLevel` rule the alarm level goes first and the warning is not
   * evaluated while the alarm is on, so one value is one alarm; the warning comes back (after its delay) when
   * the alarm has ended and the value is still over the warning limit.
   */
  private stepLevels(u: Unit, conds: Condition[], now: number, out: EngineOutput): void {
    const r = u.rule;
    if (r.sweepLevels && conds.length > 0) {
      for (const inst of [...u.insts.values()]) {
        if (inst.suppressed || conds.some((c) => c.level === inst.level)) continue;
        inst.onSince = null;
        if (isActiveState(inst.state)) this.dropout(inst, now, out, RULE_REMOVED_NOTE);
        else this.gc(inst);
      }
    }
    if (!r.twoLevel) {
      for (const c of conds) this.step(u, c, now, out);
      return;
    }
    // no phase was good, so the value is that of `tagKey`: only rules that read it report the same thing
    const mutedFor = (c: Condition) =>
      (r.type === 'threshold' && r.phaseTagKeys?.length && c.tagKey === r.tagKey
        ? r.mutedFallback
        : r.muted
      )?.get(u.deviceId);
    const active = (inst: Inst | undefined): boolean => !!inst && isActiveState(inst.state);
    for (const c of [...conds].sort((a, b) => Number(isWarning(a)) - Number(isWarning(b)))) {
      const muted = mutedFor(c);
      /** A user rule that reports this level has its own alarm on. */
      const reported = (level: string): boolean =>
        muted?.get(level)?.some((key) => active(this.insts.get(key))) ?? false;
      const upper = ALARM_LEVEL_OF[c.level];
      if (upper && (active(u.insts.get(upper)) || reported(upper))) {
        const inst = u.insts.get(c.level);
        if (!inst || inst.suppressed) continue;
        inst.onSince = null;
        if (isActiveState(inst.state)) this.dropout(inst, now, out, LEVEL_RAISED_NOTE);
        else this.gc(inst);
        continue;
      }
      // a level a user rule reports starts nothing here; one already open ends when the user's alarm is on
      const quiet =
        muted?.has(c.level) &&
        c.status !== 'unknown' &&
        (reported(c.level) || !active(u.insts.get(c.level)));
      this.step(u, quiet ? { ...c, status: 'ok' } : c, now, out);
    }
  }

  private activeLevels(u: Unit): string {
    return [...u.insts.values()]
      .filter((i) => isActiveState(i.state))
      .map((i) => i.level)
      .join();
  }

  /** Evaluates again the two-level units that leave a level of theirs to this unit. */
  private evalWaiting(u: Unit, now: number, out: EngineOutput): void {
    for (const rule of this.rules.values()) {
      const waits = [rule.muted, rule.mutedFallback].some((m) =>
        [...(m?.get(u.deviceId)?.values() ?? [])].some((ks) =>
          ks.some((k) => k.startsWith(`${u.id}|`)),
        ),
      );
      if (!waits) continue;
      const waiting = this.units.get(`${rule.id}|${u.deviceId}`);
      if (waiting) this.evalUnit(waiting, now, out);
    }
  }

  private sysCond(u: Unit, active: boolean, value: number | null): Condition {
    return {
      level: 'on',
      status: active ? 'violating' : 'ok',
      value,
      setpoint: null,
      priority: u.rule.priority,
      direction: 'none',
      tagKey: null,
      phase: null,
    };
  }

  private getInst(u: Unit, level: string): Inst {
    let inst = u.insts.get(level);
    if (!inst) {
      inst = {
        key: `${u.id}|${level}`,
        unit: u,
        level,
        state: 'normal',
        episode: 0,
        occurrences: 0,
        startedAt: null,
        lastPickupAt: null,
        clearedAt: null,
        priority: u.rule.priority,
        setpoint: null,
        lastValue: null,
        tagKey: null,
        direction: 'none',
        extremeValue: null,
        extremePhase: null,
        extremeAt: null,
        lastExtremeEmit: 0,
        shelvedUntil: null,
        suppressed: this.isSuppressed(u),
        onSince: null,
        offSince: null,
        incidentId: null,
        family: '',
        cPrio: null,
        cUnacked: false,
        cShelved: false,
        carried: false,
      };
      u.insts.set(level, inst);
      this.insts.set(inst.key, inst);
    }
    return inst;
  }

  private touchAttention(u: Unit): void {
    let need = false;
    for (const i of u.insts.values()) {
      if (i.onSince !== null || i.offSince !== null) {
        need = true;
        break;
      }
      if (i.state !== 'normal' && u.rule.type === 'rate_of_change') {
        need = true;
        break;
      }
    }
    if (need) this.attention.add(u);
    else this.attention.delete(u);
  }

  /** The per-instance state machine: delays, deadband hold, quality hold, extremes. */
  private step(u: Unit, c: Condition, now: number, out: EngineOutput): void {
    let inst = u.insts.get(c.level);
    if (!inst) {
      if (c.status !== 'violating') return;
      inst = this.getInst(u, c.level);
    }
    if (inst.suppressed) return;
    const rule = u.rule;
    if (c.value !== null) inst.lastValue = c.value;
    if (c.status !== 'unknown' && isActiveState(inst.state) && inst.priority !== c.priority) {
      // a priority edit on the rule is followed by the active alarm
      inst.priority = c.priority;
      this.recount(inst);
      out.commands.push({ kind: 'upsert', instance: this.snap(inst), transition: null });
    }
    switch (c.status) {
      case 'unknown':
        // quality hold: bad data never raises or clears, and is never shown as 0
        if (this.minuteReplay) {
          inst.onSince = null;
          inst.offSince = null;
          this.gc(inst);
        }
        return;
      case 'hold':
        inst.onSince = null;
        inst.offSince = null;
        this.gc(inst);
        return;
      case 'violating': {
        inst.offSince = null;
        if (isActiveState(inst.state)) {
          this.onViolatingActive(inst, c, now, out);
          return;
        }
        inst.onSince ??= now;
        if (now - inst.onSince >= rule.delayOnS * 1000) this.pickup(inst, c, now, out);
        return;
      }
      case 'ok': {
        inst.onSince = null;
        if (!isActiveState(inst.state)) {
          this.gc(inst);
          return;
        }
        inst.offSince ??= now;
        if (now - inst.offSince >= rule.delayOffS * 1000) this.dropout(inst, now, out);
        return;
      }
    }
  }

  private onViolatingActive(inst: Inst, c: Condition, now: number, out: EngineOutput): void {
    let changed = false;
    if (c.direction !== 'none' && c.value !== null) {
      const better =
        inst.extremeValue === null ||
        (c.direction === 'high' ? c.value > inst.extremeValue : c.value < inst.extremeValue);
      if (better) {
        inst.extremeValue = c.value;
        inst.extremePhase = c.phase;
        inst.extremeAt = now;
        this.correlator.extreme(`${inst.key}#${inst.episode}`, c.value);
        if (now - inst.lastExtremeEmit >= EXTREME_EMIT_MS) {
          inst.lastExtremeEmit = now;
          this.emit(out, inst, 'extreme', now, c.value);
          changed = false;
        } else changed = true;
      }
    }
    if (changed) out.commands.push({ kind: 'upsert', instance: this.snap(inst), transition: null });
  }

  private pickup(inst: Inst, c: Condition, now: number, out: EngineOutput): void {
    const u = inst.unit;
    inst.state = 'active_unacked';
    inst.episode += 1;
    inst.occurrences += 1;
    inst.startedAt = now;
    inst.lastPickupAt = now;
    inst.clearedAt = null;
    inst.onSince = null;
    inst.offSince = null;
    inst.priority = c.priority;
    inst.setpoint = c.setpoint;
    inst.tagKey = c.tagKey;
    inst.direction = c.direction;
    inst.lastValue = c.value;
    inst.extremeValue = c.direction === 'none' ? null : c.value;
    inst.extremePhase = c.phase;
    inst.extremeAt = c.direction === 'none' ? null : now;
    inst.lastExtremeEmit = now;
    inst.family = c.family ?? (c.tagKey ? tagFamily(c.tagKey) : '');
    this.recount(inst);
    const inc = this.correlate(inst, now);
    this.emit(out, inst, 'pickup', now, c.value);
    if (u.rule.id === SYS_LINE_GAP) this.selfAck(inst, now, out);
    if (inc) {
      out.commands.push({
        kind: 'incident',
        op: inc.opened ? 'open' : 'attach',
        incident: inc.incident,
        alarmKey: inst.key,
      });
    }
    this.noteChatter(u, now, out);
  }

  /** The data-gap record needs no acknowledgement of its own. */
  private selfAck(inst: Inst, now: number, out: EngineOutput): void {
    if (inst.state === 'active_unacked') inst.state = 'active_acked';
    else if (inst.state === 'rtn_unacked') inst.state = 'normal';
    else return;
    this.recount(inst);
    this.emit(out, inst, 'ack', now, inst.lastValue, null, LINE_GAP_ACK_NOTE);
  }

  private dropout(inst: Inst, now: number, out: EngineOutput, note: string | null = null): void {
    inst.state = inst.state === 'active_unacked' ? 'rtn_unacked' : 'normal';
    inst.clearedAt = now;
    inst.offSince = null;
    inst.onSince = null;
    this.correlator.inactive(`${inst.key}#${inst.episode}`, now);
    this.recount(inst);
    this.emit(out, inst, 'dropout', now, inst.lastValue, null, note);
    this.gc(inst);
  }

  /** Event-type alarm (counter reset, collector restart, demand peak reset): pick-up and immediate return. */
  private raiseEvent(u: Unit, at: number, value: number | null, out: EngineOutput): void {
    if (this.isSuppressed(u)) return;
    const inst = this.getInst(u, 'on');
    if (inst.suppressed) return;
    const c: Condition = {
      level: 'on',
      status: 'violating',
      value,
      setpoint: null,
      priority: u.rule.priority,
      direction: 'none',
      tagKey: null,
      phase: null,
    };
    this.pickup(inst, c, at, out);
    this.dropout(inst, at, out);
  }

  /**
   * F-12a: a line goes down (`devices` = its meters) or comes back (null). The line alarm follows; while it is down
   * the communication-lost alarms of its meters are folded into it (suppressed: no new ones, active ones leave the
   * counts, both recorded as `suppress` / `unsuppress` transitions), and come back when the line does.
   */
  private setLine(
    conn: string,
    devices: string[] | null,
    now: number,
    out: EngineOutput,
    restored = false,
  ): void {
    // a genuine restore leaves a data gap behind: from the outage start to now
    const gap =
      restored && devices === null && this.lines.has(conn)
        ? {
            devs: this.lines.get(conn)!,
            from: this.outageFrom.get(conn) ?? this.lineDownAt.get(conn) ?? now,
            to: now,
          }
        : null;
    if (devices) {
      // a line whose meters are all in the new line is a renamed connection and is replaced (a partial overlap is not)
      for (const [c, ds] of [...this.lines])
        if (c !== conn && ds.length > 0 && ds.every((x) => devices.includes(x)))
          this.setLine(c, null, now, out);
      this.lines.set(conn, devices);
      this.lineDownAt.set(conn, now);
      if (!this.outageFrom.has(conn)) this.outageFrom.set(conn, now);
      this.lineUnknown.delete(conn);
    } else {
      this.outageFrom.delete(conn);
      this.lines.delete(conn);
      this.lineUnknown.delete(conn);
      this.lineDownAt.delete(conn);
    }
    // the gap is registered BEFORE the meters are unfolded, so their data-health alarms go straight from the line
    // fold to the gap fold (no flicker of alarms or audit entries)
    const oldGapDevs = this.gapDevs;
    let gapDropped = false;
    if (gap && gap.devs.length > 0 && this.rules.get(SYS_LINE_GAP)?.enabled !== false)
      this.gaps.set(conn, newGap(gap.devs, gap.from, gap.to));
    // a new outage replaces the gap of the last one; dropped here, after the meters are in the new line (no flicker)
    else if (devices && this.gaps.delete(conn)) gapDropped = true;
    if (gap || gapDropped) this.gapDevs = this.foldedGapDevs();
    this.setSystemState('line_down', conn, devices !== null, now, out);
    if (gapDropped) this.setSystemState('line_gap', conn, false, now, out);
    const next = new Set([...this.lines.values()].flat());
    const before = this.lineDevs;
    if (!gapDropped && next.size === before.size && [...next].every((x) => before.has(x))) {
      if (gap) this.refreshGaps(now, out);
      return;
    }
    this.lineDevs = next;
    this.reindexAndReconcile(now, out);
    // meters that left the set were not evaluated while folded: evaluate them now (still offline = normal alarm)
    for (const u of this.units.values())
      if (
        (u.rule.type === 'comm_loss' || u.rule.type === 'data_health') &&
        before.has(u.deviceId) &&
        !next.has(u.deviceId) &&
        !(u.rule.type === 'data_health' && this.gapDevs.has(u.deviceId))
      )
        this.evalUnit(u, now, out);
    // meters whose gap fold ended with the dropped gap and that no line holds: evaluated again
    if (gapDropped)
      for (const u of this.units.values())
        if (
          u.rule.type === 'data_health' &&
          oldGapDevs.has(u.deviceId) &&
          !this.gapDevs.has(u.deviceId) &&
          !next.has(u.deviceId)
        )
          this.evalUnit(u, now, out);
    if (gap) this.refreshGaps(now, out);
  }

  /** A line outage ended: from now on the data-health alarms of its meters are folded into one record (G3). */
  private startGap(
    conn: string,
    devs: readonly string[],
    from: number,
    to: number,
    now: number,
    out: EngineOutput,
  ): void {
    if (
      devs.length === 0 ||
      now - to >= LINE_GAP_KEEP_MS ||
      this.rules.get(SYS_LINE_GAP)?.enabled === false
    )
      return;
    this.gaps.set(conn, newGap(devs, from, to));
    this.syncGaps(now, out);
  }

  private noteStatus(deviceId: string, online: boolean, t: number): void {
    let log = this.statusLog.get(deviceId);
    if (!log) this.statusLog.set(deviceId, (log = []));
    // a replayed event can be older than a live status that arrived first
    let i = log.length;
    while (i > 0 && log[i - 1]!.t > t) i--;
    log.splice(i, 0, { t, online });
    if (log.length <= STATUS_LOG_MAX) return;
    for (const g of this.gaps.values()) if (g.devs.includes(deviceId)) this.ownGap(g, deviceId);
    log.shift();
  }

  /**
   * A meter's own gap. Start: when it went offline, if it was already offline as the outage began, else the start of
   * the outage. End: its first answer at or after the start of the outage (null: not seen back). The earliest end
   * ever found stands.
   */
  private ownGap(g: Gap, deviceId: string): { start: number; end: number | null } {
    const known = g.times.get(deviceId);
    let start: number | null = null;
    for (const x of this.statusLog.get(deviceId) ?? []) {
      if (x.t >= g.from) {
        if (!x.online) continue;
        if (known && known.end <= x.t) return known;
        const found = { start: start ?? g.from, end: x.t };
        g.times.set(deviceId, found);
        return found;
      }
      if (x.online) start = null;
      else start ??= x.t;
    }
    return known ?? { start: start ?? g.from, end: null };
  }

  /** A status change of a meter: its gap times, and whether it leaves the fold. */
  private followGaps(deviceId: string, now: number, out: EngineOutput): void {
    if (![...this.gaps.values()].some((g) => g.devs.includes(deviceId))) return;
    this.releaseLost(now, out);
    this.refreshGaps(now, out);
  }

  /**
   * A meter that is lost again after it was back leaves the fold once its communication-lost alarm has outlasted the
   * message hold without being folded into a line alarm: a second outage of the whole line has its event by then.
   */
  private releaseLost(now: number, out: EngineOutput): void {
    // without the stream nothing says a meter is still lost
    if (!this.upstreamUp) return;
    let changed = false;
    for (const g of this.gaps.values())
      for (const d of g.devs) {
        if (g.released.has(d) || this.lineDevs.has(d)) continue;
        const { end } = this.ownGap(g, d);
        if (end === null) continue;
        const rule = this.idx.get(d)?.get('@online')?.[0]?.rule;
        const need = (rule?.delayOnS ?? 0) * 1000 + COMM_HOLD_MS;
        let lost: number | null = null;
        let long = false;
        for (const x of this.statusLog.get(d) ?? []) {
          if (x.t <= end) continue;
          // only the time the stream was there to see counts
          if (!x.online) lost ??= Math.max(x.t, this.upstreamSince);
          else if (lost !== null) {
            long ||= x.t - lost >= need;
            lost = null;
          }
        }
        if (long || (lost !== null && now - lost >= need)) {
          g.released.add(d);
          changed = true;
        }
      }
    if (changed) this.syncGaps(now, out);
  }

  /** A meter leaves the fold early once a whole hour since it answered again has good data. */
  private releaseGoodHour(
    deviceId: string,
    pct: number | null,
    now: number,
    out: EngineOutput,
  ): void {
    if (pct === null || this.live.get(deviceId)?.online === false) return;
    let changed = false;
    for (const g of this.gaps.values()) {
      if (!g.devs.includes(deviceId) || g.released.has(deviceId)) continue;
      const back = this.ownGap(g, deviceId).end;
      if (back === null) continue;
      for (const u of this.units.values()) {
        const r = u.rule;
        if (u.deviceId !== deviceId || r.type !== 'data_health' || !u.live) continue;
        // the health window ends at the last whole minute
        const start = Math.floor(now / 60_000) * 60_000 - r.windowMin * 60_000;
        if (start >= back && pct >= r.minPct) {
          g.released.add(deviceId);
          changed = true;
        }
        break;
      }
    }
    if (changed) this.syncGaps(now, out);
  }

  private foldedGapDevs(): Set<string> {
    return new Set(
      [...this.gaps.values()].flatMap((g) => g.devs.filter((d) => !g.released.has(d))),
    );
  }

  private dropGap(conn: string, now: number, out: EngineOutput): void {
    if (!this.gaps.delete(conn)) return;
    this.syncGaps(now, out);
    this.setSystemState('line_gap', conn, false, now, out);
  }

  private syncGaps(now: number, out: EngineOutput): void {
    const next = this.foldedGapDevs();
    const before = this.gapDevs;
    if (next.size !== before.size || [...next].some((x) => !before.has(x))) {
      this.gapDevs = next;
      this.reindexAndReconcile(now, out);
      // meters that left the set were not evaluated while folded: evaluate them now (still low = normal alarm)
      for (const u of this.units.values())
        if (u.rule.type === 'data_health' && before.has(u.deviceId) && !next.has(u.deviceId))
          this.evalUnit(u, now, out);
    }
    this.refreshGaps(now, out);
  }

  /**
   * The one record per line: how many of its meters have a data-health result under their limit, and how long the
   * outage lasted. Meters with no result yet are not counted; with no result at all the record is left as it is.
   */
  private refreshGaps(now: number, out: EngineOutput): void {
    const rule = this.sysRule('line_gap');
    if (!rule) return;
    for (const [conn, g] of this.gaps) {
      let known = 0;
      let n = 0;
      for (const d of g.devs) {
        if (g.released.has(d)) continue;
        const pct = this.health.get(d);
        if (pct === undefined || pct === null) continue;
        known++;
        for (const u of this.units.values())
          if (
            u.deviceId === d &&
            u.rule.type === 'data_health' &&
            u.live &&
            u.rule.enabled &&
            pct < u.rule.minPct
          ) {
            n++;
            break;
          }
      }
      const extra = {
        meters: g.devs.map((d) => {
          const { start, end } = this.ownGap(g, d);
          return {
            deviceId: d,
            minutes: end === null ? null : Math.max(1, Math.round((end - start) / 60_000)),
          };
        }),
      };
      const have = this.units.get(`${rule.id}|${conn}`);
      // no health result yet: the record itself is left as it is, only its meter list follows
      if (known === 0 && g.released.size < g.devs.length) {
        if (have) this.setGapExtra(have, extra, out);
        continue;
      }
      const u = this.lazyUnit(rule, conn);
      const min = Math.max(1, Math.round((g.to - g.from) / 60_000));
      const label = `Data gap after line outage: ${n} ${n === 1 ? 'meter' : 'meters'}, ${min} min`;
      const changed =
        (n > 0 && u.label !== label) || JSON.stringify(u.extra) !== JSON.stringify(extra);
      const before = changed ? [...u.insts.values()].filter((i) => isActiveState(i.state)) : [];
      if (n > 0) u.label = label;
      u.extra = extra;
      u.sys = { active: n > 0, value: n };
      this.evalUnit(u, now, out);
      for (const inst of before) {
        if (!isActiveState(inst.state)) continue;
        this.emitUpdate(out, inst);
      }
    }
  }

  private setGapExtra(u: Unit, extra: Record<string, unknown>, out: EngineOutput): void {
    if (JSON.stringify(u.extra) === JSON.stringify(extra)) return;
    u.extra = extra;
    for (const inst of u.insts.values()) if (isActiveState(inst.state)) this.emitUpdate(out, inst);
  }

  private emitUpdate(out: EngineOutput, inst: Inst): void {
    const alarm = this.snap(inst);
    out.commands.push({ kind: 'upsert', instance: alarm, transition: null });
    out.frames.push({ type: 'alarm', transition: 'update', alarm });
  }

  /** Start-up: an outage that ended shortly before the API started (rebuilt from the stored line events). */
  applyGap(
    conn: string,
    devs: readonly string[],
    from: number,
    to: number,
    now: number,
  ): EngineOutput {
    const out = emptyOutput();
    this.startGap(conn, devs, from, to, now, out);
    return this.finish(out);
  }

  /**
   * Start-up: rebuilds the state of one line from its stored events WITHOUT raising or clearing anything for outages
   * that are over. `down` raises the alarm if none is open (a line that went down while the API was away); `unknown`
   * (the collector restarted after it) keeps an open alarm, never raises one; `up` ends an open alarm, never raises.
   */
  applyLine(
    conn: string,
    st: { kind: 'down' | 'unknown'; devices: string[]; from?: number } | { kind: 'up' },
    at: number,
    now: number,
  ): EngineOutput {
    const out = emptyOutput();
    if (st.kind === 'up') {
      if (this.lines.has(conn) || this.lineAlarmActive(conn)) this.setLine(conn, null, at, out);
    } else if (st.kind === 'down') this.setLine(conn, st.devices, at, out);
    else if (this.lineAlarmActive(conn)) {
      this.setLine(conn, st.devices, at, out);
      this.lineUnknown.set(conn, at);
    }
    // the outage began at its first `line_down`, not at the last one the fold replayed
    if (st.kind !== 'up' && st.from !== undefined && this.lines.has(conn))
      this.outageFrom.set(conn, Math.min(st.from, this.outageFrom.get(conn) ?? st.from));
    void now;
    return this.finish(out);
  }

  private lineAlarmActive(conn: string): boolean {
    const i = this.insts.get(`${SYS_LINE_DOWN}|${conn}|on`);
    return !!i && isActiveState(i.state);
  }

  /** Start-up: brings every instance's suppressed flag in step with the rules and lines now known (emits the changes). */
  reindexSuppression(now: number): EngineOutput {
    return this.reindexAndReconcile(now);
  }

  /**
   * Ends line alarms nothing can end any more: a line alarm without a known line (its end event was missed), and a
   * line none of whose meters exists any more (connection removed). `existing` = every meter the host evaluates.
   */
  reconcileLines(existing: ReadonlySet<string>, now: number): EngineOutput {
    const out = emptyOutput();
    for (const [conn, ds] of [...this.lines])
      if (!ds.some((x) => existing.has(x))) this.setLine(conn, null, now, out);
    for (const s of this.snapshots())
      if (s.ruleId === SYS_LINE_DOWN && isActiveState(s.state) && !this.lines.has(s.deviceId))
        this.setSystemState('line_down', s.deviceId, false, now, out);
    // a gap record nothing keeps alive (the 65 minutes ran out while the API was down)
    for (const s of this.snapshots())
      if (s.ruleId === SYS_LINE_GAP && isActiveState(s.state) && !this.gaps.has(s.deviceId))
        this.setSystemState('line_gap', s.deviceId, false, now, out);
    // a stored record that still asks for an acknowledgement (written before this rule)
    for (const inst of [...this.insts.values()])
      if (inst.unit.rule.id === SYS_LINE_GAP && !inst.suppressed) {
        this.selfAck(inst, now, out);
        this.gc(inst);
      }
    // a partial-read warning of a meter that no longer exists
    for (const s of this.snapshots())
      if (s.ruleId === SYS_PARTIAL_READ && isActiveState(s.state) && !existing.has(s.deviceId))
        this.setSystemState('partial_read', s.deviceId, false, now, out);
    return this.finish(out);
  }

  private eventSystem(check: SystemCheck, at: number, out: EngineOutput): void {
    const rule = this.sysRule(check);
    if (rule) this.raiseEvent(this.lazyUnit(rule, ''), at, null, out);
  }

  private sysRule(check: SystemCheck): EngineRule | undefined {
    for (const r of this.rules.values()) if (r.type === 'system' && r.check === check) return r;
    return undefined;
  }

  private setSystemState(
    check: SystemCheck,
    source: string,
    active: boolean,
    now: number,
    out: EngineOutput,
    value: number | null = null,
  ): void {
    if (!STATE_CHECKS.has(check)) return;
    const rule = this.sysRule(check);
    if (!rule) return;
    const u = this.lazyUnit(rule, source);
    u.sys = { active, value };
    this.evalUnit(u, now, out);
  }

  // ---------------------------------------------------------------- chatter, incidents, counts

  private prunePickups(ruleId: string, now: number): number[] {
    const arr = this.rulePickups.get(ruleId) ?? [];
    while (arr.length && now - arr[0]! > CHATTER_WINDOW_MS) arr.shift();
    this.rulePickups.set(ruleId, arr);
    return arr;
  }

  private noteChatter(u: Unit, now: number, out: EngineOutput): void {
    if (u.rule.type === 'system') return;
    const arr = this.prunePickups(u.rule.id, now);
    arr.push(now);
    if (arr.length > this.settings.chatterMaxPerMin && !this.chattering.has(u.rule.id)) {
      this.chattering.add(u.rule.id);
      this.setSystemState('chattering', u.rule.id, true, now, out, arr.length);
    }
  }

  private correlate(inst: Inst, now: number) {
    const r = inst.unit.rule;
    if (r.type === 'system') {
      inst.incidentId = null;
      return null;
    }
    const nominal = r.type === 'threshold' ? r.nominal : undefined;
    const unit =
      r.type === 'threshold' || r.type === 'derived_threshold' || r.type === 'rate_of_change'
        ? r.unit
        : undefined;
    const res = this.correlator.pickup({
      memberId: `${inst.key}#${inst.episode}`,
      alarmKey: inst.key,
      siteId: r.siteId,
      deviceId: inst.unit.deviceId,
      category: r.category,
      ruleType: r.type,
      ruleName: r.name,
      family: inst.family,
      dir: levelDir(inst.level),
      priority: inst.priority,
      extreme: inst.extremeValue,
      ...(nominal !== undefined ? { nominal } : {}),
      ...(unit !== undefined ? { unit } : {}),
      now,
    });
    inst.incidentId = res.incident.id;
    return res;
  }

  private contrib(inst: Inst): { prio: EnginePriority | null; unacked: boolean; shelved: boolean } {
    // the data-gap record is informational: it is in no badge count
    const counted =
      !inst.suppressed && inst.state !== 'normal' && inst.unit.rule.id !== SYS_LINE_GAP;
    const shelved = counted && inst.shelvedUntil !== null;
    return {
      prio: counted && !shelved ? inst.priority : null,
      unacked:
        counted && !shelved && (inst.state === 'active_unacked' || inst.state === 'rtn_unacked'),
      shelved,
    };
  }

  private recount(inst: Inst): void {
    const n = this.contrib(inst);
    if (inst.cPrio !== null) this.totals[inst.cPrio] -= 1;
    if (inst.cUnacked) this.totals.unacked -= 1;
    if (inst.cShelved) this.totals.shelved -= 1;
    if (n.prio !== null) this.totals[n.prio] += 1;
    if (n.unacked) this.totals.unacked += 1;
    if (n.shelved) this.totals.shelved += 1;
    inst.cPrio = n.prio;
    inst.cUnacked = n.unacked;
    inst.cShelved = n.shelved;
  }

  private recountGone(inst: Inst): void {
    inst.state = 'normal';
    this.recount(inst);
  }

  /** Drop instances that never fired and hold nothing (keeps the map small). */
  private gc(inst: Inst): void {
    if (
      inst.state === 'normal' &&
      inst.occurrences === 0 &&
      inst.onSince === null &&
      inst.offSince === null
    ) {
      inst.unit.insts.delete(inst.level);
      this.insts.delete(inst.key);
    }
  }

  private emit(
    out: EngineOutput,
    inst: Inst,
    kind: AlarmTransitionKind,
    at: number,
    value: number | null,
    actorId: string | null = null,
    note: string | null = null,
  ): void {
    const alarm = this.snap(inst);
    const transition: TransitionInfo = { kind, at, value, actorId, note };
    out.commands.push({ kind: 'upsert', instance: alarm, transition });
    out.frames.push({ type: 'alarm', transition: kind, alarm });
  }

  private finish(out: EngineOutput): EngineOutput {
    const t = this.totals;
    const key = `${t.high},${t.medium},${t.low},${t.info},${t.unacked},${t.shelved}`;
    if (key !== this.lastCountsKey) {
      this.lastCountsKey = key;
      out.frames.push({ type: 'alarm_counts', counts: { ...t } });
    }
    return out;
  }

  private snap(inst: Inst): InstanceSnapshot {
    const u = inst.unit;
    const r = u.rule;
    let highlighted = false;
    if (isActiveState(inst.state)) {
      highlighted = true;
      for (const o of u.insts.values()) {
        if (
          o !== inst &&
          isActiveState(o.state) &&
          PRIORITY_ORDER[o.priority] > PRIORITY_ORDER[inst.priority]
        ) {
          highlighted = false;
          break;
        }
      }
    }
    return {
      key: inst.key,
      episode: inst.episode,
      ruleId: r.id,
      ruleType: r.type,
      ruleName: u.label ?? r.levelNames?.[inst.level] ?? r.name,
      siteId: r.siteId,
      deviceId: u.deviceId,
      level: inst.level,
      category: r.category,
      priority: inst.priority,
      state: inst.state,
      occurrences: inst.occurrences,
      startedAt: inst.startedAt,
      lastPickupAt: inst.lastPickupAt,
      clearedAt: inst.clearedAt,
      setpoint: inst.setpoint,
      lastValue: inst.lastValue,
      tagKey: inst.tagKey,
      direction: inst.direction,
      extremeValue: inst.extremeValue,
      extremePhase: inst.extremePhase,
      extremeAt: inst.extremeAt,
      shelvedUntil: inst.shelvedUntil,
      suppressed: inst.suppressed,
      chattering: this.chattering.has(r.id),
      highlighted,
      incidentId: inst.incidentId,
      ...(u.extra ? { extra: u.extra } : {}),
    };
  }

  private pushRoc(key: string, t: number, v: number, now: number): void {
    let b = this.roc.get(key);
    if (!b) {
      b = { t: [], v: [] };
      this.roc.set(key, b);
    }
    b.t.push(t);
    b.v.push(v);
    const keep = now - (this.rocMax.get(key) ?? 0);
    let n = 0;
    while (n < b.t.length - 1 && b.t[n]! < keep) n++;
    if (n > 0) {
      b.t.splice(0, n);
      b.v.splice(0, n);
    }
  }
}
