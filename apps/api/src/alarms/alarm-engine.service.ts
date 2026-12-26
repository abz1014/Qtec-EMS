/**
 * The Nest host of the alarm engine (B1.10, plan rev 3 section 4.1.4). It replaces the W5 interval evaluator:
 *
 *  - input: the relay listener (value deltas, device status, upstream), the 1 s tick, the 5 min data-health
 *    check and the 30 s collector-event poll;
 *  - state: the pure `AlarmEngineCore` (B1.7), rebuilt from the stored rules when rules or the hierarchy
 *    change and hydrated from the database at start-up;
 *  - output: a write-behind queue (sequential, retried) that stores pick-ups, drop-outs, acks, extremes and
 *    incidents through the B1.6 repositories, and SSE frames (`alarm`, `alarm_counts`, `incident`) through the relay.
 *
 * Alarm row ids are assigned here, at pick-up, so a frame carries the id the row will have. REST acks go the
 * other way: the row is acknowledged first (revision check), then the engine learns about it (`applyAck`).
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import {
  SETTING_CONTRACT_MDI_KW,
  settingNumber,
  type AlarmFrame,
  type IncidentFrame,
  type AlarmV2Dto,
  type IncidentDto,
} from '@qtech-ems/contracts';
import {
  AlarmInstanceRepository,
  AlarmRuleRepository,
  type AlarmListFilter,
  IncidentRepository,
  type AlarmDbKind,
  type AlarmInstanceRecord,
  type AlarmPickupInput,
  type AlarmPeak,
} from '../app-db/alarm.repositories';
import { DuplicateError, SettingsRepository } from '../app-db/app.repositories';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { HistoryRepository } from '../history/history.repository';
import { LiveRelayService } from '../live/live-relay.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { dbErrorCode, isPerRecordError, isPermanentDbError, isTransientDbError } from './db-errors';
import { AlarmNotifier, NOTIFY_MIN_PRIORITY } from './alarm-notifier';
import { HeldReadings } from './held-readings';
import { CatchUpHistory } from './catchup-history';
import {
  endedAndCameBack,
  incidentEnd,
  MAX_MISSING_MIN,
  recordedEnd,
  SeenMinutes,
} from './engine/outage';
import { incidentSnapshotToDto, snapshotToDto, type DtoNames, type LiveMeta } from './alarm-mapper';
import { NO_REFS, refsFromTags, withSiteLimits, type DeviceRefs } from './device-refs';
import { readSiteLimits } from '../settings/site-limits';
import {
  baseRuleId,
  dbDirection,
  dbLevel,
  dbPhase,
  engineDirection,
  engineLevel,
  isSystemRuleId,
  systemRuleUuid,
} from './engine-map';
import {
  BUCKET_MS,
  CATCHUP_CAP_MS,
  REPLAY_TICK_MS,
  SKIPPED_REASON,
  partitionRules,
  planWindow,
  readPairs,
  replayWindow,
  wholeMinutes,
  type CatchUpWindow,
} from './engine/catchup';
import {
  AlarmEngineCore,
  COMM_HOLD_MS,
  LEVEL_RAISED_NOTE,
  RULE_REMOVED_NOTE,
  METER_REPLACED_NOTE,
  END_NOT_KNOWN_NOTE,
} from './engine/engine';
import {
  PRIORITY_ORDER,
  isActiveState,
  type DeviceInfo,
  type EngineCommand,
  type EngineEvent,
  type EngineOutput,
  type EnginePriority,
  type EngineRule,
  type IncidentSnapshot,
  type InstanceSnapshot,
  type ValueDelta,
} from './engine/state';
import { SYSTEM_RULE_IDS, buildSystemRules, type SystemRuleOverride } from './engine/system-rules';
import { buildPqRules, demandLevels, muteDuplicates, withLimitLevels } from './limit-levels';
import { docToEngineRule, legacyToEngineRules, parseRuleDoc, sumDemand } from './rule-mapper';
import { ensureSeeded } from './rule-seed';
import { ScopeResolver, type SiteDir } from './scope-resolver';
import { SystemHealthChecks } from './system-health.checks';

/** `detail.clearReason` of a row closed at start-up for housekeeping (migrated, duplicate): not a recovery either. */
const STARTUP_CLOSE = 'startup_close';

/** A recheck cleared the row without seeing it end (`recordedEnd`). */
const notSeen = (row: AlarmInstanceRecord): boolean =>
  row.detail?.['endNotSeen'] === true && !row.detail['clearReason'];

/** How a replayed occurrence really ended; `raised` = the alarm level took over. */
interface EpisodeEnd {
  instance: InstanceSnapshot;
  at: number;
  raised: boolean;
}

export const TICK_MS = 1000;
export const TOUCH_MS = 5000;
export const HEALTH_MS = 5 * 60_000;
export const EVENTS_MS = 30_000;
export const REBUILD_MS = 5 * 60_000;
/** The engine writes a sign of life this often; the catch-up after a stop starts from the last one. */
export const HEARTBEAT_MS = 15_000;
/** Commands applied by a catch-up between two waits for the write queue to drain. */
export const CATCHUP_APPLY_BATCH = 500;
/**
 * A read of the review list that has no answer by now is given up, whatever holds it up. The database pool drops
 * the connection of an unanswered read after the same time (`query_timeout` in `DbService`).
 */
export const HELD_READ_TIMEOUT_MS = 15_000;
/** Site setting that holds the last sign of life (`{ v: epoch ms }`). */
export const HEARTBEAT_KEY = 'alarm_engine_alive';
/**
 * Never a message, whatever its priority is set to: the data-gap record only explains the line alarm, and a held
 * energy reading stays inside the EMS (owner answer 42).
 */
const NEVER_SENT: ReadonlySet<string> = new Set([
  SYSTEM_RULE_IDS.lineGap,
  SYSTEM_RULE_IDS.energyHeld,
]);
/** Site setting that holds a catch-up window not yet finished (`{ from, to, truncated?, notify? }`; `{}` when none). */
export const PENDING_KEY = 'alarm_catchup_pending';
/** Site setting with the meter-offline messages still held (`{ items: [{ id, due }], incidents: [...] }`). */
export const HELD_KEY = 'alarm_notify_held';
/**
 * A meter-offline notification waits this long (owner answer G4), so that it can fold into a line or gateway alarm:
 * when the line alarm comes, or the meter answers again, within the time, nothing is sent for the meter.
 */
export const COMM_NOTIFY_HOLD_MS = COMM_HOLD_MS;
/** A held message waits this long after the live stream is back: the meters' own status has to arrive first. */
export const HELD_LIVE_GRACE_MS = 10_000;
/** Incident ids a catch-up derives (see `incId`) carry version 5 and variant 8; random ids are version 4. */
const isCatchUpIncidentId = (id: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8/.test(id);
/** Alarm rows newer than the sign of life count as a later stop time only this close to it (a beat + margin). */
/** A catch-up window on record: from (first minute) to (end, exclusive). */
interface PendingWindow {
  from: number;
  to: number;
  truncated: boolean;
  /** Not on record: set when this is (or holds) the fresh gap of this start. */
  newest?: boolean;
}
/** What the repeat-run check needs from the stored rows: found-on-catch-up starts, and every row's start..clear span. */
interface StoredRows {
  starts: Map<string, { at: number; id: string; incident: string | null; open: boolean }[]>;
  spans: Map<string, { from: number; to: number; id: string; incident: string | null }[]>;
  /** Rows the live engine stored inside the window that are still on. */
  running: Map<string, { at: number; id: string; incident: string | null; open: boolean }[]>;
}
export const ACTIVITY_MARGIN_MS = 5000;
/** The "evaluation paused" notice stays up this long after a start. */
export const STARTUP_GRACE_MS = 5000;
/** Rule types whose alarms have levels (the engine keys them lo/hi/...), unlike `on` rules. */
const LEVELLED_RULES: ReadonlySet<string> = new Set([
  'threshold',
  'derived_threshold',
  'demand_mdi',
]);
const REFS_TTL_MS = 5 * 60_000;
const QUEUE_CAP = 50_000;
/**
 * Absolute ceiling of the queue, for every kind of job. Jobs are per alarm id (one per episode), so a long database
 * outage can still grow the queue: at the ceiling the oldest waiting job of a CLOSED episode is evicted (counted as
 * dropped; the start-up restore reconciles what the database misses), and when there is none the new job is
 * dropped and counted.
 */
export const QUEUE_HARD_CAP = 100_000;
/** Ceiling of the steps waiting in all jobs together: jobs are bounded by the cap above, this bounds memory. */
export const QUEUE_STEP_CAP = 400_000;
/** History `extreme` steps one waiting job may hold; past it the last one is overwritten with the newest peak. */
export const MAX_EXTREME_HISTORY = 16;

/** The three limits above, injectable so tests can use small ones. Production keeps the defaults. */
export interface QueueLimits {
  hardCap: number;
  stepCap: number;
  maxExtreme: number;
}
export const DEFAULT_QUEUE_LIMITS: Readonly<QueueLimits> = {
  hardCap: QUEUE_HARD_CAP,
  stepCap: QUEUE_STEP_CAP,
  maxExtreme: MAX_EXTREME_HISTORY,
};
/** A new peak is a history row only when it beats the last queued one by this fraction of |extreme - setpoint|. */
const EXTREME_HISTORY_FRACTION = 0.02;
const MAX_ATTEMPTS = 6;
const FAILING_AFTER_ATTEMPTS = 3;
const EVENT_KINDS = [
  'counter_reset',
  'watchdog_restart',
  'service_stop',
  'line_down',
  'line_restored',
  'comm_fail',
  'comm_restored',
  'partial_read',
  'partial_read_restored',
] as const;
/** The events the start-up reconcile replays: the lines, the meters' own returns and the partial reads. */
const REPLAY_KINDS = EVENT_KINDS.filter(
  (k) => k !== 'counter_reset' && k !== 'watchdog_restart' && k !== 'service_stop',
);
/** How far back the start-up reconcile reads line events. */
const LINE_LOOKBACK_MS = 7 * 24 * 3600 * 1000;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** What the host keeps per live alarm key (engine key `<rule>|<device>|<level>`). */
interface Meta {
  id: string;
  episode: number;
  dbRuleId: string | null;
  kind: string;
  unit: string;
  ruleRevision: number;
  nominal?: number;
  ack: LiveMeta['ack'];
  /** Display name of the operator whose shelve or unshelve is being stored (read once by the queued write). */
  actorName?: string;
  /** Row of the previous, cleared-and-unacknowledged occurrence of this key: closed once this pick-up is stored. */
  supersedes?: string;
  /** Built-in facts stored in the row's detail (the data-gap record and its line alarm). */
  extra?: Record<string, unknown>;
  /** Detail the replay stamped on this row (`foundOnCatchUp`...): later frames and refreshes carry it too. */
  catchUpMark?: Record<string, unknown>;
  /** Last extreme queued as a history row (the deadband of the next one is measured from it). */
  historyExtreme?: number;
  /** What the database already holds (decides which writes a change needs). */
  persisted: {
    extreme: number | null;
    priority: EnginePriority;
    lastValue: number | null;
    chattering: boolean;
    /** The alarm text stored with it (it changes for `rule_unresolved`: the reason). */
    ruleName?: string;
  };
}

interface RuleEntry {
  dbRuleId: string | null;
  kind: string;
  unit: string;
  revision: number;
  nominal?: number;
}

type StepKind =
  | 'pickup'
  | 'dropout'
  | 'ack'
  | 'shelve'
  | 'unshelve'
  | 'suppress'
  | 'unsuppress'
  | 'extreme'
  | 'extreme_silent'
  | 'refresh'
  | 'detail'
  | 'chattering';

/**
 * Suppress/unsuppress collapse to their net state: only the latest step of the pair waits. Shelve/unshelve do not:
 * a collapsed pair would write no audit row for the operator's shelve.
 */
const TOGGLE_GROUP: Partial<Record<StepKind, string>> = {
  suppress: 'suppress',
  unsuppress: 'suppress',
};

/**
 * Latest-state steps: a newer one of the same kind replaces the waiting one. `extreme` is not one of them: each
 * one writes a history row (its number per job is bounded by `MAX_EXTREME_HISTORY` and the deadband instead).
 */
const REPLACEABLE: ReadonlySet<StepKind> = new Set([
  'extreme_silent',
  'refresh',
  'detail',
  'chattering',
]);

interface Step {
  kind: StepKind;
  label: string;
  run: () => Promise<unknown>;
}

interface Job {
  label: string;
  /** touch = live value refresh (coalesced, droppable); write = everything else. */
  type: 'touch' | 'write';
  /** Still waiting in the queue (not started): a touch job in this state can take a newer value. */
  waiting: boolean;
  /** Alarm row a pick-up job creates (acks wait for it). */
  creates?: string;
  /** Alarm job: the ordered state changes of one alarm id (one episode), `next` = the one to run (resumed after a retry). */
  alarmId?: string;
  steps?: Step[];
  next: number;
  run: () => Promise<void>;
  /** Tries of the current step that failed for another reason than the database being away (`MAX_ATTEMPTS`). */
  attempts: number;
  /**
   * The earliest time a replay needs for what it holds (queued, or for a new alarm the start of its breach): the
   * sign of life never passes a write that still waits.
   */
  since: number;
  /** Tries of the current step that found the database away: they only make the pause longer. */
  stalls?: number;
  /** Queued by a catch-up: its window is on record by its own rules. */
  replayed?: boolean;
  /** Since when the current step has failed with an error one record can cause by itself. */
  stuckSince?: number;
  /** Another record was stored past this one: its failures are its own, and count. */
  proven?: boolean;
}

/** After this long on one record, another, independent one is tried past it. */
const STUCK_MS = 10 * 60_000;
/** Two losses at most this far apart share one window (a longer one would be cut to its newest 24 hours). */
const LOSS_JOIN_MS = 60 * 60_000;

/** The engine key a job writes for (`<kind> <key>`, without the suffix of a replayed older occurrence). */
const recordKey = (job: Job): string => job.label.slice(job.label.indexOf(' ') + 1).split('#')[0]!;

/** What a catch-up did (returned by `catchUp`, logged, and kept in `lastCatchUp`). */
export interface CatchUpReport {
  window: CatchUpWindow;
  /** Rules replayed (enabled threshold, derived, demand and power-factor rules). */
  rules: number;
  /** Enabled rules not replayed, by type. */
  skipped: Record<string, number>;
  /** Stored minutes read. */
  rows: number;
  /** Alarms raised from history (pick-ups the live engine could not have made). */
  raised: number;
  /** Alarms that ended during the gap or while replaying. */
  cleared: number;
}

/** The built-in facts a stored row carries (see `Meta.extra`). */
const storedExtra = (detail: Record<string, unknown>): { extra?: Record<string, unknown> } => {
  const extra = Object.fromEntries(
    ['notCounted', 'meters', 'linkedAlarmId']
      .filter((k) => detail?.[k] !== undefined)
      .map((k) => [k, detail[k]]),
  );
  return Object.keys(extra).length > 0 ? { extra } : {};
};

const unitOf = (r: EngineRule): string => {
  if ('unit' in r && typeof r.unit === 'string') return r.unit;
  return r.type === 'demand_mdi' ? '%' : '';
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

@Injectable()
export class AlarmEngineService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AlarmEngine');
  readonly engine = new AlarmEngineCore({}, { newIncidentId: randomUUID });
  /** Resolves when the first load (rules, restore) finished (or failed and was scheduled for retry). */
  ready: Promise<void> = Promise.resolve();
  /** Overridable clock for tests. */
  now: () => number = () => Date.now();
  /** First retry delay of the write-behind queue (doubles per attempt, max 30 s). Tests lower it. */
  retryBaseMs = 1000;
  /** Longest pause between two tries of a write. */
  retryMaxMs = 30_000;
  /** A write has failed and the queue has not emptied since: no sign of life is written meanwhile. */
  private stalled = false;
  /**
   * A write was thrown out of a full queue or refused: no sign of life is written until the time since the last one
   * is on record for a replay (`recordLoss`).
   */
  private lostWrites = false;
  /** End of the last lost time put on record: the sign of life goes on after it, so the windows stay apart. */
  private lossEnd = 0;
  /** The loss still owes its "Alarm write failures" alarm (after an outage that one is up already). */
  private lossNotRaised = false;
  /** A record tried ahead of the stuck one it was taken past (see `tryAnother`). */
  private ahead: { job: Job; stuck: Job } | undefined;
  /** Ends the pause between two tries at once (a stop does not wait it out). */
  private wake?: () => void;
  /** Longest outage replayed at start (the newest part of a longer one). */
  catchUpCapMs = CATCHUP_CAP_MS;
  /** Pause between the attempts of a failed catch-up read (3 attempts). */
  catchUpRetryMs = 2000;
  /** The last catch-up of this run (undefined when none ran). */
  lastCatchUp: CatchUpReport | undefined;

  private meta = new Map<string, Meta>();
  private idToKey = new Map<string, string>();
  /** Ids that were a stored row's already, and the row their alarm got instead (until it ends). */
  private readonly takenAs = new Map<string, string>();
  /** Those whose alarm has ended: forgotten once the queue is empty, when nothing queued asks for them any more. */
  private readonly takenDone = new Set<string>();
  /** Rows the database stored under another id than the one the engine asked for (asked -> stored). */
  private storedAs = new Map<string, string>();
  /** Who shelved a live alarm and why, by engine key: a new episode of a shelved alarm inherits the shelf (ISA-18.2). */
  private shelfInfo = new Map<string, { by: string; actorId: string | null; note: string }>();
  /** Which stored minutes each window of this start had, by window start: an end after a hole is not real. */
  private seenByWindow = new Map<number, SeenMinutes>();
  /** The windows replayed by this start. */
  private replayedWindows: PendingWindow[] = [];
  /** The window being replayed has to stay on record: an older one could change what it says. */
  private holdWindow = false;
  private recheckFrom = 0;
  /** `<engine rule>|<device>` -> keys of its levels (highlight groups). */
  private groups = new Map<string, Set<string>>();
  private published = new Map<string, boolean>();
  private engineRules = new Map<string, EngineRule>();
  private ruleEntries = new Map<string, RuleEntry>();
  private dbToEngine = new Map<string, string[]>();
  private dirs = new Map<string, SiteDir>();
  private deviceInfo: Record<string, DeviceInfo> = {};
  private retiredIds = new Set<string>();
  /** F-11: retired meters that are the old one of a replacement. */
  private replacedIds = new Set<string>();
  /** True while a catch-up replays history: live readings wait, notifications are held, rows carry the mark. */
  private catchingUp = false;
  /** N-42: one read of the review list at a time, so an earlier answer never follows a later one. */
  private readingHeld = false;
  private catchUpMark: Record<string, unknown> | null = null;
  /** The replay's own core while a catch-up runs: operator acks and shelves go to it too (the hand-off would undo them). */
  private replayCore: AlarmEngineCore | undefined;
  /** True only while the output of the replay itself is being applied (marks and held notifications are for it alone). */
  private replaying = false;
  /** True while the output of an older (recorded) window is applied: nothing of it is published. */
  private replayingOld = false;
  /** Key suffixes of older windows whose meta still has to go (once their writes are done). */
  private oldSuffixes = new Set<string>();
  /** Set when rows of a catch-up could not be written: the stop time stays where it was, the next start retries. */
  /** Alarm ids a finished-but-unannounced catch-up still has to notify (from the pending window). */
  private pendingNotify: string[] = [];
  /** Meter-offline notifications being held, by engine key. */
  private held = new Map<string, { id: string; due: number }>();
  /** Incidents a meter-offline alarm opened: announced after the same hold, if one of those meters is still out. */
  /**
   * Each meter of a held incident has its own due time, kept until it is judged. No meter left: its time came with
   * every meter back, and a meter that joins it starts a new hold. A closed incident takes no more meters.
   */
  private heldIncidents = new Map<
    string,
    { dto: IncidentDto; meters: Map<string, number>; closed?: boolean }
  >();
  /** Since when the live stream is up. */
  private liveSince = 0;
  private heldSave: Promise<unknown> = Promise.resolve();
  /** Windows still to replay (on record in `PENDING_KEY`), oldest first. */
  private pendingWindows: PendingWindow[] = [];
  /** Newest alarm transition just after the last sign of life, read before the restore (see `readPriorActivity`). */
  private priorActivity: number | null = null;
  /** True once the apply phase of the current window began (a retry after that would apply twice). */
  private applyStarted = false;
  /** Longest wait for the write queue to empty during a catch-up, before the start hands over. */
  catchUpDrainMs = 30_000;
  /** Readings that arrived during a catch-up, latest per (device, tag). */
  private pendingLatest = new Map<string, ValueDelta>();
  /** A catch-up was applied in this run: a restarted `start()` must not apply another. */
  private catchUpDone = false;
  /** Open incidents of an interrupted catch-up: the start-up does not close them; the repeat run does (or `start`). */
  private readonly deferredIncidentCloses = new Set<string>();
  /** A rule rebuild was asked for while a catch-up ran: done at the hand-off. */
  private rebuildAfterCatchUp = false;
  private refsCache = new Map<string, { at: number; refs: DeviceRefs }>();
  private tagKeysCache = new Map<string, { at: number; keys: ReadonlySet<string> }>();

  private pending: ValueDelta[] = [];
  private flushHandle: NodeJS.Immediate | undefined;
  private timers: NodeJS.Timeout[] = [];
  private unsubs: (() => void)[] = [];
  private stopped = false;
  private started = false;
  private startedAt = 0;
  /** The first attempt's start time: rows closed by any attempt's restore are not spans (see `storedStarts`). */
  private firstStartedAt: number | null = null;
  private pausedNotice = false;
  private lastTouchAt = 0;
  private eventCursor = { time: new Date(0).toISOString(), id: NIL_UUID };

  private queue: Job[] = [];
  private touchJobs = new Map<string, { job: Job; value: { v: number | null } }>();
  /** Pick-up writes not stored yet, by alarm id: acks wait for their own entry only. */
  private pendingCreates = new Map<string, { done: Promise<void>; resolve: () => void }>();
  /** Queue ceilings (tests set small ones before queuing anything: `Object.assign(host.limits, ...)`). */
  readonly limits: QueueLimits = { ...DEFAULT_QUEUE_LIMITS };
  /** The waiting job of each alarm id (state changes join it). */
  private alarmJobs = new Map<string, Job>();
  /**
   * Alarm ids whose pick-up was refused or evicted at the ceiling: the row does not exist, so every later step for
   * the id is dropped (counted) instead of queued. Cleared only when the episode's meta is replaced (`newMeta`) or dropped (`dropMeta`).
   */
  private unstored = new Set<string>();
  private coalesced = 0;
  private extremesMerged = 0;
  /** Steps still waiting in all alarm jobs (see `QUEUE_STEP_CAP`). */
  private stepsQueued = 0;
  private droppedState = 0;
  private deadLetters = 0;
  /** Rules that need meters (demand) and found none, as engine rule ids (info alarm each). */
  private unresolved = new Map<string, string | undefined>();
  private draining: Promise<void> | undefined;
  private writeFailing = false;
  private rebuildP: Promise<void> | undefined;
  private rebuildAgain = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly rules: AlarmRuleRepository,
    private readonly instances: AlarmInstanceRepository,
    private readonly incidents: IncidentRepository,
    private readonly settings: SettingsRepository,
    private readonly systemSettings: SystemSettingsService,
    private readonly resolver: ScopeResolver,
    private readonly history: HistoryRepository,
    private readonly health: SystemHealthChecks,
    private readonly live: LiveRelayService,
    @Optional() private readonly notifier?: AlarmNotifier,
    @Optional() private readonly catchUpHistory?: CatchUpHistory,
    @Optional() private readonly heldReadings?: HeldReadings,
  ) {}

  // ------------------------------------------------------------------------------------------ lifecycle

  onModuleInit(): void {
    this.unsubs.push(
      this.live.addListener({
        onValue: (d, k, v) => this.onValue(d, k, v),
        onDevice: (d, online) => this.onDevice(d, online),
        onSnapshot: (s) => this.onSnapshot(s),
        onUpstream: (st) => this.onUpstream(st),
      }),
      this.resolver.onInvalidated(() => void this.requestRebuild()),
    );
    // no counts until the stored alarms are restored: a partial value would flash on every client
    this.live.setAlarmCountsProvider(() => (this.started ? this.engine.counts() : null));
    this.ready = this.start();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.flushHandle) clearImmediate(this.flushHandle);
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.live.setAlarmCountsProvider(undefined);
    // a start still running (a catch-up) ends first: its rows must be written before the queue is flushed
    await Promise.race([this.ready, sleep(30_000)]);
    await this.flush(3000);
    await this.heldSave;
    // a clean stop leaves an exact stop time: the next start catches up from here. Not with writes still waiting:
    // they are lost now, and the next start must replay from before them
    if (this.queue.length > 0 || this.draining)
      this.log.error(
        `${this.queue.length} alarm writes were not stored before the stop; no stop time is written, ` +
          'the next start replays the alarms from the last sign of life',
      );
    else if (this.started) await this.writeHeartbeat();
  }

  /** The timers run unless `alarmEvalMs` is 0 (tests drive `tick`, `flush`, ... by hand). */
  private get timersOn(): boolean {
    return (this.config.alarmEvalMs ?? TICK_MS) > 0;
  }

  private async start(): Promise<void> {
    try {
      const now = this.now();
      this.startedAt = now;
      this.firstStartedAt ??= now;
      this.eventCursor = { time: new Date(now).toISOString(), id: NIL_UUID };
      // before the restore: it stamps `now` on the rows it closes
      this.priorActivity = await this.readPriorActivity();
      await this.rebuild(true);
      // before the line reconcile: a line alarm found there cancels the held meter messages
      await this.loadHeld();
      await this.reconcileLines(now);
      await this.runCatchUp(now);
      // what the repeat run did not close is closed now, as at any start
      if (!this.stopped) await this.closeDeferredIncidents(now);
      // stopped during the catch-up: no hand-off, no stop time, no timers; the next start replays the rest
      if (this.stopped) return;
      this.started = true;
      // restart notice: evaluation was not running while the API was down (acceptance B1.6: "evaluation paused")
      this.pausedNotice = true;
      this.liveSince = now;
      this.handle(this.engine.setEnginePaused(true, now));
      this.handle(this.engine.setUpstream(this.live.status() === 'up', now));
      this.onSnapshot(this.live.snapshot());
      await this.writeHeartbeat();
      if (this.timersOn) this.startTimers();
    } catch (e) {
      this.log.error(`alarm engine start failed, retrying in 30 s: ${(e as Error).message}`);
      if (!this.stopped) {
        const t = setTimeout(() => {
          this.ready = this.start();
        }, 30_000);
        t.unref();
      }
    }
  }

  private startTimers(): void {
    const every = (ms: number, fn: () => Promise<void> | void) => {
      const t = setInterval(() => {
        Promise.resolve(fn()).catch((e: unknown) =>
          this.log.warn(`alarm engine task failed: ${(e as Error).message}`),
        );
      }, ms);
      t.unref();
      this.timers.push(t);
    };
    every(TICK_MS, () => this.tick());
    every(EVENTS_MS, () => this.pollEvents());
    every(EVENTS_MS, () => this.pollHeldReadings());
    every(HEALTH_MS, () => this.runHealth());
    every(REBUILD_MS, () => this.requestRebuild());
    every(HEARTBEAT_MS, () => this.writeHeartbeat());
    const first = setTimeout(() => void this.runHealth().catch(() => undefined), 20_000);
    first.unref();
  }

  // ------------------------------------------------------------------------------------------ live input

  private onValue(
    deviceId: string,
    key: string,
    v: { v: number | null; q: number; t: string },
  ): void {
    const t = Date.parse(v.t);
    const delta: ValueDelta = {
      deviceId,
      tagKey: key,
      v: v.v,
      q: v.q,
      ...(Number.isFinite(t) ? { t } : {}),
    };
    // during a catch-up only the latest reading of each tag is kept
    if (this.catchingUp) this.pendingLatest.set(`${deviceId}|${key}`, delta);
    else this.pending.push(delta);
    if (!this.flushHandle && !this.stopped) {
      this.flushHandle = setImmediate(() => {
        this.flushHandle = undefined;
        this.flushDeltas();
      });
    }
  }

  private onDevice(deviceId: string, online: boolean): void {
    this.flushDeltas();
    // the relay reports every meter offline when it loses the stream: that says nothing about the meter
    this.handle(
      this.engine.deviceStatus(deviceId, online, this.now(), this.live.status() !== 'up'),
    );
  }

  private onSnapshot(snap: {
    devices: {
      id: string;
      online: boolean;
      values: Record<string, { v: number | null; q: number; t: string }>;
    }[];
  }): void {
    this.flushDeltas();
    for (const d of snap.devices) {
      this.handle(this.engine.deviceStatus(d.id, d.online, this.now()));
      for (const [k, v] of Object.entries(d.values)) this.onValue(d.id, k, v);
    }
    this.flushDeltas();
  }

  private onUpstream(status: 'up' | 'down'): void {
    if (status === 'up') this.liveSince = this.now();
    this.flushDeltas();
    this.handle(this.engine.setUpstream(status === 'up', this.now()));
  }

  /** Feeds the buffered deltas to the engine as one batch. */
  flushDeltas(): void {
    // a catch-up is replaying history: live readings wait (kept in `pending`) until it has handed over the state
    if (this.catchingUp) return;
    if (this.pendingLatest.size > 0) {
      this.pending = [...this.pendingLatest.values(), ...this.pending];
      this.pendingLatest.clear();
    }
    if (this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    this.handle(this.engine.ingest(batch, this.now()));
  }

  // ------------------------------------------------------------------------------------------ scheduled work

  /** One engine tick (delays, stale, shelve expiry, incident close) plus the periodic value touch. */
  async tick(now = this.now()): Promise<void> {
    this.flushDeltas();
    if (this.pausedNotice && now - this.startedAt >= STARTUP_GRACE_MS) {
      this.pausedNotice = false;
      this.handle(this.engine.setEnginePaused(false, now));
    }
    this.handle(this.engine.tick(now));
    this.sendHeld(now);
    if (now - this.lastTouchAt >= TOUCH_MS) {
      this.lastTouchAt = now;
      this.touchValues();
    }
  }

  /** Stores the live value of active alarms that changed since the last write (no revision, no transition). */
  touchValues(): void {
    for (const s of this.engine.snapshots()) {
      if (!isActiveState(s.state)) continue;
      const m = this.meta.get(s.key);
      if (!m || m.persisted.lastValue === s.lastValue) continue;
      m.persisted.lastValue = s.lastValue;
      this.enqueueTouch(s.key, m.id, s.lastValue);
    }
  }

  /** The 5 minute data-health check of every site. */
  async runHealth(now = this.now()): Promise<void> {
    for (const [siteId, dir] of this.dirs) {
      const results = await this.health.dataHealth(siteId, dir.enabledIds, now);
      this.handle(this.engine.dataHealth(results, now));
    }
  }

  /** The 30 s collector-event poll (counter resets, collector restarts and stops). */
  async pollEvents(now = this.now()): Promise<void> {
    const recs = await this.history.eventsSince(
      this.eventCursor.time,
      this.eventCursor.id,
      EVENT_KINDS,
      500,
    );
    const last = recs[recs.length - 1];
    if (!last) {
      this.handle(this.engine.reconcileLines(this.knownDeviceIds(), now));
      return;
    }
    this.eventCursor = { time: last.time, id: last.id };
    const events: EngineEvent[] = recs.map((r) => ({
      id: r.id,
      time: Date.parse(r.time),
      kind: r.kind,
      deviceId: r.device_id,
      detail: r.detail,
    }));
    this.handle(this.engine.events(events, now));
    this.handle(this.engine.reconcileLines(this.knownDeviceIds(), now));
  }

  /** N-42: the held-reading alarms follow the review list (30 s). */
  async pollHeldReadings(now = this.now()): Promise<void> {
    if (!this.heldReadings || this.catchingUp || this.readingHeld) return;
    this.readingHeld = true;
    let timer: NodeJS.Timeout | undefined;
    try {
      const waiting = await Promise.race([
        this.heldReadings.waitingByDevice(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('the list of held readings did not answer')),
            HELD_READ_TIMEOUT_MS,
          );
          timer.unref();
        }),
      ]);
      // a catch-up may have started while the list was read: the next round sets the alarms
      if (this.catchingUp) return;
      this.handle(this.engine.heldReadings(waiting, now));
    } finally {
      clearTimeout(timer);
      this.readingHeld = false;
    }
  }

  private knownDeviceIds(): Set<string> {
    const ids = new Set<string>();
    for (const dir of this.dirs.values()) for (const id of dir.devices.keys()) ids.add(id);
    return ids;
  }

  /**
   * F-12a: brings the line alarms in step with the collector after a start. The line events written while the API
   * was down (or before the alarm was raised) are replayed in order, from a week back or from the oldest stored line
   * alarm; a line alarm no event explains, or whose meters are gone, is ended.
   */
  private async reconcileLines(now: number): Promise<void> {
    let from = now - LINE_LOOKBACK_MS;
    for (const s of this.engine.snapshots())
      if (s.ruleId === 'sys.line_down' && s.startedAt !== null)
        from = Math.min(from, s.startedAt - 60_000);
    // The events only rebuild the state of each line (last word wins); alarms are raised or cleared only to match
    // that final state and the stored open rows. An outage that started and ended inside the window raises nothing.
    type LineState = {
      kind: 'down' | 'unknown' | 'up';
      devices: string[];
      at: number;
      /** when the outage this state belongs to began (an `up` keeps the outage it ended) */
      from?: number;
    };
    const last = new Map<string, LineState>();
    // the newest meter list each connection reported, and its start reports, whatever its final state
    const lists = new Map<string, { devices: string[]; at: number }>();
    const starts = new Map<string, number[]>();
    // meter returns and losses, in order, and the last word on each meter's partial read
    const meterEvents: EngineEvent[] = [];
    const partial = new Map<string, EngineEvent>();
    let cursor = { time: new Date(from).toISOString(), id: NIL_UUID };
    for (;;) {
      const recs = await this.history.eventsSince(cursor.time, cursor.id, REPLAY_KINDS, 500);
      for (const r of recs) {
        if (r.kind !== 'line_down' && r.kind !== 'line_restored') {
          if (!r.device_id) continue;
          const e: EngineEvent = {
            id: r.id,
            time: Date.parse(r.time),
            kind: r.kind,
            deviceId: r.device_id,
            detail: r.detail,
          };
          if (r.kind === 'comm_fail' || r.kind === 'comm_restored') meterEvents.push(e);
          else partial.set(r.device_id, e);
          continue;
        }
        const d = r.detail as { connection?: unknown; devices?: unknown; start?: unknown } | null;
        const conn = d?.connection;
        if (typeof conn !== 'string' || conn === '') continue;
        const at = Date.parse(r.time);
        const prev = last.get(conn);
        if (r.kind === 'line_down') {
          const devices = Array.isArray(d?.devices)
            ? d.devices.filter((x): x is string => typeof x === 'string')
            : [];
          last.set(conn, {
            kind: 'down',
            devices,
            at,
            from: prev && prev.kind !== 'up' ? (prev.from ?? prev.at) : at,
          });
          lists.set(conn, { devices, at });
        } else if (d?.start === true) {
          starts.set(conn, [...(starts.get(conn) ?? []), at]);
          // collector restart: unknown, keeps the devices of the outage it interrupts
          if (prev && prev.kind !== 'up')
            last.set(conn, {
              kind: 'unknown',
              devices: prev.devices,
              at,
              from: prev.from ?? prev.at,
            });
          else if (prev)
            last.set(conn, prev); // still up: the outage it ended stays known (data gap)
          else last.set(conn, { kind: 'up', devices: [], at });
        } else if (prev && prev.kind !== 'up')
          // the line came back: keep the outage (its meters and start) for the data-gap record
          last.set(conn, { kind: 'up', devices: prev.devices, at, from: prev.from ?? prev.at });
        else last.set(conn, { kind: 'up', devices: [], at });
      }
      const tail = recs[recs.length - 1];
      if (!tail || recs.length < 500) break;
      cursor = { time: tail.time, id: tail.id };
    }
    // (One collector per database is assumed: see LINE_START_BURST_MS.)
    // A down line is not an outage to raise again when it no longer exists: all its meters are gone (connection
    // removed), a LATER list of another connection holds all of its meters (renamed), or a later collector start
    // reported other connections but not this one (a start reports every multi-meter connection it has). An open
    // alarm of a dropped line is ended by the reconcile below.
    const known = this.knownDeviceIds();
    const allStarts = [...starts].flatMap(([c, ts]) => ts.map((t) => ({ c, t })));
    for (const [conn, st] of [...last]) {
      if (st.kind === 'up') continue;
      const gone = st.devices.length > 0 && !st.devices.some((d) => known.has(d));
      const replaced =
        st.devices.length > 0 &&
        [...lists].some(
          ([c, l]) => c !== conn && l.at > st.at && st.devices.every((d) => l.devices.includes(d)),
        );
      const own = starts.get(conn) ?? [];
      const missedStart = allStarts.some(
        (o) => o.c !== conn && o.t > st.at && !own.some((t) => Math.abs(t - o.t) <= 60_000),
      );
      if (gone || replaced || missedStart) last.delete(conn);
    }
    for (const [conn, st] of last)
      this.handle(
        this.engine.applyLine(
          conn,
          st.kind === 'up'
            ? { kind: 'up' }
            : {
                kind: st.kind,
                devices: st.devices,
                ...(st.from !== undefined ? { from: st.from } : {}),
              },
          st.at,
          now,
        ),
      );
    // an outage that ended less than an hour ago still has its data gap: folded into one record (answer G3)
    for (const [conn, st] of last)
      if (st.kind === 'up' && st.devices.length > 0 && st.from !== undefined)
        this.handle(this.engine.applyGap(conn, st.devices, st.from, st.at, now));
    this.handle(this.engine.events([...meterEvents, ...partial.values()], now));
    this.handle(this.engine.reconcileLines(this.knownDeviceIds(), now));
    // a stored `suppressed` flag that no rule or line holds any more (the line ended while the API was down)
    this.handle(this.engine.reindexSuppression(now));
  }

  // ------------------------------------------------------------------------------------------ rules

  /** Reloads rules, hierarchy and settings into the engine. Coalesces concurrent requests. */
  requestRebuild(): Promise<void> {
    if (this.catchingUp) {
      // the replay works on the rules it started with; the rebuild waits for the hand-off
      this.rebuildAfterCatchUp = true;
      return Promise.resolve();
    }
    if (this.rebuildP) {
      this.rebuildAgain = true;
      return this.rebuildP;
    }
    this.rebuildP = (async () => {
      do {
        this.rebuildAgain = false;
        try {
          await this.rebuild(false);
        } catch (e) {
          this.log.warn(`rule rebuild failed: ${(e as Error).message}`);
        }
      } while (this.rebuildAgain && !this.stopped);
    })().finally(() => {
      this.rebuildP = undefined;
    });
    return this.rebuildP;
  }

  /** Whether the device has this tag at all (offline or stale is another matter). A failed lookup says yes. */
  private async hasTag(deviceId: string, key: string, now: number): Promise<boolean> {
    const hit = this.tagKeysCache.get(deviceId);
    if (hit && now - hit.at < REFS_TTL_MS) return hit.keys.has(key);
    try {
      const keys = new Set((await this.history.listTags(deviceId)).map((t) => t.key));
      this.tagKeysCache.set(deviceId, { at: now, keys });
      return keys.has(key);
    } catch (e) {
      this.log.warn(`tag lookup failed for ${deviceId}: ${(e as Error).message}`);
      return true;
    }
  }

  private async refsOf(deviceId: string, now: number): Promise<DeviceRefs> {
    const hit = this.refsCache.get(deviceId);
    if (hit && now - hit.at < REFS_TTL_MS) return hit.refs;
    let refs = NO_REFS;
    try {
      refs = refsFromTags(await this.history.listTags(deviceId));
    } catch (e) {
      this.log.warn(`tag lookup failed for ${deviceId}: ${(e as Error).message}`);
    }
    this.refsCache.set(deviceId, { at: now, refs });
    return refs;
  }

  private async rebuild(first: boolean): Promise<void> {
    const now = this.now();
    const siteIds = await this.resolver.siteIds();
    const all: EngineRule[] = [];
    const entries = new Map<string, RuleEntry>();
    const dbToEngine = new Map<string, string[]>();
    const info: Record<string, DeviceInfo> = {};
    const retired = new Set<string>();
    const replaced = new Set<string>();
    const dirs = new Map<string, SiteDir>();
    const add = (r: EngineRule, e: RuleEntry): void => {
      all.push(r);
      entries.set(r.id, e);
      if (e.dbRuleId) dbToEngine.set(e.dbRuleId, [...(dbToEngine.get(e.dbRuleId) ?? []), r.id]);
    };

    let primary = true;
    /** Why a demand rule resolved no meter (shown in the log next to the rule_unresolved alarm). */
    const why = new Map<string, string>();
    for (const siteId of [...siteIds].sort()) {
      const dir = await this.resolver.directory(siteId);
      dirs.set(siteId, dir);
      await ensureSeeded(siteId, this.rules, this.settings);
      const records = await this.rules.list(siteId);
      const users = records.filter((r) => !r.isSystemOverride);
      const overrides: SystemRuleOverride[] = records
        .filter((r) => r.isSystemOverride)
        .map((r) => ({
          ruleId: r.name,
          priority: r.priority,
          enabled: r.enabled,
        }));

      const refs = new Map<string, DeviceRefs>();
      for (const id of dir.enabledIds) refs.set(id, await this.refsOf(id, now));
      const siteLimits = await readSiteLimits(this.settings, siteId);
      const refsOf = (id: string): DeviceRefs =>
        withSiteLimits(refs.get(id) ?? NO_REFS, siteLimits);

      const siteFrom = all.length;
      const legacy = users.filter((r) => r.legacy);
      const legacyDevices = this.resolver.resolveLegacy(dir, legacy);
      for (const r of legacy) {
        const eng = legacyToEngineRules(
          { ...r, kind: r.kind as never, name: r.name, category: r.category },
          legacyDevices.get(r.id) ?? [],
          refsOf,
          siteLimits.mdiAlarmPct ?? undefined,
        );
        for (const e0 of eng) {
          // demand over several incomers: one rule that sums them (the alarm carries the first incomer)
          const e = sumDemand(
            withLimitLevels(e0, r.params, refsOf(e0.deviceIds[0] ?? ''), siteLimits),
          );
          add(e, { dbRuleId: r.id, kind: r.kind, unit: unitOf(e), revision: r.revision });
        }
      }
      for (const r of users.filter((x) => !x.legacy)) {
        const parsed = parseRuleDoc(r.doc);
        if (!parsed.ok) {
          this.log.warn(
            `rule ${r.id} has an invalid document and is not evaluated: ${parsed.error}`,
          );
          continue;
        }
        const doc = parsed.doc;
        let devices: string[];
        if (doc.type === 'demand_mdi') {
          const src = this.resolver.demandSources(
            dir,
            doc.scope.kind === 'node' ? doc.scope.id : null,
            doc.source,
          );
          devices = src.ids;
          if (src.unresolved) why.set(r.id, src.unresolved);
        } else devices = this.resolver.scopeDevices(dir, doc.scope);
        let eng = sumDemand(docToEngineRule(r, doc, devices));
        // N-12: a demand rule without its own percentages follows the site's two levels
        // every demand rule ends the levels it no longer has (a warning typed into it drops the alarm level)
        if (eng.type === 'demand_mdi')
          eng =
            eng.warnPct === undefined && eng.highPct === undefined
              ? demandLevels(eng, siteLimits)
              : { ...eng, sweepLevels: true };
        // a threshold the user took out of the rule ends its alarm
        else if (eng.type === 'threshold' || eng.type === 'derived_threshold')
          eng = { ...eng, sweepLevels: true };
        add(eng, {
          dbRuleId: r.id,
          kind: r.kind,
          unit: unitOf(eng),
          revision: r.revision,
          ...(doc.type === 'threshold' && doc.nominal !== undefined
            ? { nominal: doc.nominal }
            : {}),
        });
      }
      for (const r of buildPqRules(siteId, dir.enabledIds, siteLimits))
        add(r, { dbRuleId: systemRuleUuid(r.id), kind: r.type, unit: unitOf(r), revision: 1 });
      // a user's rule at the very same limit is the one that reports it
      all.splice(siteFrom, all.length - siteFrom, ...muteDuplicates(all.slice(siteFrom)));
      if (primary) {
        // The legacy comm-loss rule is the same condition as the built-in one: it stays the owner of comm loss
        // (priority, enabled and delays of existing sites are kept) and the built-in is not added next to it.
        const hasLegacyComm = legacy.some((r) => r.kind === 'comm_loss');
        for (const sr of buildSystemRules({
          siteId,
          allDeviceIds: dir.enabledIds,
          overrides,
        })) {
          if (hasLegacyComm && sr.id === SYSTEM_RULE_IDS.commLost) continue;
          add(sr, {
            dbRuleId: systemRuleUuid(sr.id),
            kind: sr.type,
            unit: unitOf(sr),
            revision: 1,
          });
        }
        primary = false;
      }
      const mdi = settingNumber((await this.settings.get(siteId, SETTING_CONTRACT_MDI_KW))?.value);
      for (const id of dir.devices.keys()) {
        info[id] = {
          contractMdiKw: mdi,
          mdiAlarmPct: siteLimits.mdiAlarmPct,
          kwFactor: refsOf(id).kwFactor,
        };
      }
      for (const id of dir.retiredIds) retired.add(id);
      // switched off and replaced: one that is in use again (a spare) keeps its own alarms
      for (const id of dir.replacedIds)
        if (dir.devices.get(id)?.enabled === false) replaced.add(id);
    }

    const [windowS, quietS] = await Promise.all([
      this.systemSettings.get('incident_window_s'),
      this.systemSettings.get('incident_quiet_s'),
    ]);
    this.engine.configure({ incidentWindowS: windowS, incidentQuietS: quietS });

    this.dirs = dirs;
    this.deviceInfo = info;
    this.retiredIds = retired;
    this.ruleEntries = entries;
    this.dbToEngine = dbToEngine;
    this.engineRules = new Map(all.map((r) => [r.id, r]));
    this.replacedIds = replaced;
    this.engine.setDeviceInfo(info);
    // before the rules: a rule that goes with the meter must not end its alarms as "rule removed"
    this.handle(this.engine.setReplacedDevices(replaced, now, false));
    this.handle(this.engine.setRules(all, now));
    this.handle(this.engine.setDisabledDevices(retired, now));
    // a demand rule without a total meter is not silent: one info alarm per such rule
    const nowUnresolved = new Map<string, string | undefined>(
      all
        .filter((r) => r.type === 'demand_mdi' && r.enabled && r.deviceIds.length === 0)
        .map((r) => [r.id, why.get(r.id)] as const),
    );
    // a summed source that never reports the demand tag would keep the demand unknown for ever: say so, with its name
    for (const r of all) {
      if (r.type !== 'demand_mdi' || !r.enabled || nowUnresolved.has(r.id)) continue;
      const tag = r.tagKey ?? 'p_dmd_present';
      for (const dev of r.sumDeviceIds ?? r.deviceIds) {
        if (await this.hasTag(dev, tag, now)) continue;
        const name = [...dirs.values()].map((d) => d.devices.get(dev)?.name).find(Boolean) ?? dev;
        nowUnresolved.set(r.id, `meter "${name}" has no demand reading (${tag})`);
        break;
      }
    }
    for (const [id, reason] of nowUnresolved) {
      if (this.unresolved.has(id)) {
        // still unresolved: only the text changes (a pinned meter retired, then the pin removed, ...)
        if (this.unresolved.get(id) !== reason) {
          this.log.warn(
            `demand rule "${id}" is not evaluated: ${reason ?? 'no incomer (Total meter) found in the hierarchy'}`,
          );
          this.handle(this.engine.setRuleUnresolved(id, true, now, reason));
        }
        continue;
      }
      this.log.warn(
        `demand rule "${id}" is not evaluated: ${reason ?? 'no incomer (Total meter) found in the hierarchy'}`,
      );
      this.handle(this.engine.setRuleUnresolved(id, true, now, reason));
    }
    for (const id of this.unresolved.keys()) {
      if (!nowUnresolved.has(id)) this.handle(this.engine.setRuleUnresolved(id, false, now));
    }
    this.unresolved = nowUnresolved;
    this.cleanMeta();
    if (first) {
      await this.restore(siteIds, now);
      // the stored alarms of replaced meters are in the engine only now; which lines are down is not known yet
      this.handle(this.engine.setReplacedDevices(replaced, now, false));
    } else if (replaced.size > 0) await this.unhideReplaced(siteIds, now);
  }

  /** Forgets host state of instances the engine dropped (removed rules). */
  private cleanMeta(): void {
    for (const key of [...this.meta.keys()]) {
      if (this.engine.snapshot(key)) continue;
      this.dropMeta(key, this.meta.get(key)!.id);
    }
  }

  // ------------------------------------------------------------------------------------------ restart

  private engineIdOfRow(r: AlarmInstanceRecord): string | null {
    if (!r.ruleId) return null;
    for (const id of this.engineRules.keys()) {
      if (isSystemRuleId(id) && systemRuleUuid(id) === r.ruleId) return id;
    }
    const ids = this.dbToEngine.get(r.ruleId);
    if (!ids) return null;
    return (
      ids.find((id) => this.engineRules.get(id)?.deviceIds.includes(r.deviceId)) ?? ids[0] ?? null
    );
  }

  /** The engine's snapshot of a stored row that is taken over, and the host state that goes with it. */
  private adoptRow(
    key: string,
    r: AlarmInstanceRecord,
    engineId: string,
    level: string,
    counts: ReadonlyMap<string, number>,
    now: number,
  ): Partial<InstanceSnapshot> {
    const shelved =
      r.shelvedUntil && r.shelvedUntil.getTime() > now ? r.shelvedUntil.getTime() : null;
    const snap: Partial<InstanceSnapshot> = {
      ruleId: engineId,
      deviceId: r.deviceId,
      level,
      state: r.ackState,
      episode: 1,
      occurrences: counts.get(`${r.ruleId ?? ''}|${r.deviceId}|${r.level}`) ?? 1,
      startedAt: r.startedAt.getTime(),
      lastPickupAt: r.lastPickupAt.getTime(),
      clearedAt: r.clearedAt ? r.clearedAt.getTime() : null,
      priority: r.priority,
      setpoint: r.setpoint,
      lastValue: r.lastValue,
      tagKey: r.tagKey,
      direction: engineDirection(r.direction),
      extremeValue: r.extremeValue,
      extremePhase: r.extremePhase,
      extremeAt: r.extremeAt ? r.extremeAt.getTime() : null,
      shelvedUntil: shelved,
      suppressed: r.suppressed,
      ...(typeof r.detail?.['ruleName'] === 'string' ? { ruleName: r.detail['ruleName'] } : {}),
    };
    const entry = this.ruleEntries.get(engineId);
    this.setMeta(key, engineId, r.deviceId, {
      id: r.id,
      episode: 1,
      dbRuleId: r.ruleId,
      kind: r.kind,
      unit: r.unit,
      ruleRevision: r.ruleRevision,
      ...(entry?.nominal !== undefined ? { nominal: entry.nominal } : {}),
      ...storedExtra(r.detail),
      ack: r.acknowledgedAt
        ? { at: r.acknowledgedAt.getTime(), by: r.acknowledgedBy, note: r.ackNote }
        : null,
      persisted: {
        extreme: r.extremeValue,
        priority: r.priority,
        lastValue: r.lastValue,
        chattering: r.chattering,
        ...(typeof r.detail?.['ruleName'] === 'string' ? { ruleName: r.detail['ruleName'] } : {}),
      },
    });
    return snap;
  }

  /** F-11: the unacknowledged alarms of replaced meters that are hidden; held readings are not part of it. */
  private async hiddenUnacked(siteId: string): Promise<AlarmInstanceRecord[]> {
    const heldRule = systemRuleUuid(SYSTEM_RULE_IDS.energyHeld);
    const page = await this.instances.list(siteId, {
      view: 'all',
      acknowledged: false,
      shelved: 'include',
      deviceIds: [...this.replacedIds],
      limit: 1000,
    });
    return page.items.filter(
      (r) => r.suppressed && r.ruleId !== heldRule && this.replacedIds.has(r.deviceId),
    );
  }

  /**
   * F-11: a link saved after the start. A hidden alarm of the old meter that the engine does not hold (stored before
   * the restart, or an older one of the same rule) is taken over again, or just made visible where it cannot be.
   */
  private async unhideReplaced(siteIds: readonly string[], now: number): Promise<void> {
    const snaps: Partial<InstanceSnapshot>[] = [];
    const taken = new Set<string>();
    for (const siteId of siteIds) {
      const hidden = await this.hiddenUnacked(siteId);
      if (hidden.length === 0) continue;
      const counts = await this.instances.occurrenceCounts(siteId);
      for (const r of hidden) {
        const engineId = this.engineIdOfRow(r);
        const rule = engineId ? this.engineRules.get(engineId) : undefined;
        if (
          engineId &&
          rule &&
          !(r.level === '' && (LEVELLED_RULES.has(rule.type) || rule.twoLevel))
        ) {
          const level = engineLevel(rule.type, r.level);
          const key = `${engineId}|${r.deviceId}|${level}`;
          // the engine holds this row itself and brings it back with its own writes
          if (this.meta.get(key)?.id === r.id && this.engine.snapshot(key)) continue;
          if (!taken.has(key) && (this.engine.snapshot(key)?.state ?? 'normal') === 'normal') {
            taken.add(key);
            snaps.push(this.adoptRow(key, r, engineId, level, counts, now));
            continue;
          }
        }
        await this.instances.setSuppressed(r.id, false, new Date(now));
      }
    }
    if (snaps.length === 0) return;
    this.handle(this.engine.restore(snaps, now), true);
    this.handle(this.engine.setReplacedDevices(this.replacedIds, now));
  }

  /**
   * Hydrates the engine from the database (active and unacknowledged alarms), closes the rows nothing evaluates
   * any more (rule or meter removed while the API was down) and closes incidents left open (incidents are not
   * restored: AD-B4). Called once, after the first rule build.
   */
  private async restore(siteIds: readonly string[], now: number): Promise<void> {
    const snaps: Partial<InstanceSnapshot>[] = [];
    const rows: { row: AlarmInstanceRecord; key: string | null }[] = [];
    const toClose: { row: AlarmInstanceRecord; reason: string; clearReason?: string }[] = [];
    /** Rows of replaced meters the engine cannot take over: ended, never acknowledged by the system. */
    const replaced: AlarmInstanceRecord[] = [];
    const heldRule = systemRuleUuid(SYSTEM_RULE_IDS.energyHeld);
    const ofReplaced = (r: AlarmInstanceRecord): boolean =>
      this.replacedIds.has(r.deviceId) && r.ruleId !== heldRule;
    const duplicate = (row: AlarmInstanceRecord): void => {
      if (ofReplaced(row)) replaced.push(row);
      else
        toClose.push({
          row,
          reason: 'closed at start-up: duplicate occurrence',
          clearReason: STARTUP_CLOSE,
        });
    };
    for (const siteId of siteIds) {
      const counts = await this.instances.occurrenceCounts(siteId);
      const byId = new Map<string, AlarmInstanceRecord>();
      for (const r of await this.instances.listActive(siteId)) byId.set(r.id, r);
      const unacked = await this.instances.list(siteId, {
        view: 'unacked',
        shelved: 'include',
        limit: 1000,
      });
      for (const r of unacked.items) byId.set(r.id, r);
      // the list above leaves hidden rows out; those of a replaced meter must come back to be acknowledged
      if (this.replacedIds.size > 0)
        for (const r of await this.hiddenUnacked(siteId)) byId.set(r.id, r);
      // one row per key: the active one, else the newest; the others are closed
      const chosen = new Map<
        string,
        { row: AlarmInstanceRecord; engineId: string; level: string }
      >();
      const better = (a: AlarmInstanceRecord, b: AlarmInstanceRecord): boolean =>
        a.state !== b.state
          ? a.state === 'active'
          : a.lastPickupAt.getTime() > b.lastPickupAt.getTime();
      for (const r of byId.values()) {
        if (r.ackState === 'normal') continue;
        const engineId = this.engineIdOfRow(r);
        const rule = engineId ? this.engineRules.get(engineId) : undefined;
        const levelMissing =
          !!rule && r.level === '' && (LEVELLED_RULES.has(rule.type) || !!rule.twoLevel);
        if (ofReplaced(r) && (!engineId || !rule || levelMissing)) {
          replaced.push(r);
          continue;
        }
        if (!engineId || !rule) {
          toClose.push({
            row: r,
            reason: 'closed at start-up: its rule or meter no longer exists',
            // the condition did not end: System Events must not read this clear as "restored" (X3Q-P2R-06)
            clearReason: 'rule_removed',
          });
          continue;
        }
        if (r.level === '' && (LEVELLED_RULES.has(rule.type) || rule.twoLevel)) {
          // a W5 row written before levels existed: the engine tracks this rule per level, so the row cannot be
          // continued; it is closed and the engine raises a fresh row if the condition still holds
          toClose.push({
            row: r,
            reason: 'closed at start-up: W5 alarm migrated to levels',
            clearReason: STARTUP_CLOSE,
          });
          continue;
        }
        const level = engineLevel(rule.type, r.level);
        const key = `${engineId}|${r.deviceId}|${level}`;
        const have = chosen.get(key);
        if (!have) chosen.set(key, { row: r, engineId, level });
        else if (better(r, have.row)) {
          duplicate(have.row);
          chosen.set(key, { row: r, engineId, level });
        } else duplicate(r);
      }
      for (const [key, { row: r, engineId, level }] of chosen) {
        rows.push({ row: r, key });
        snaps.push(this.adoptRow(key, r, engineId, level, counts, now));
      }
    }
    this.handle(this.engine.restore(snaps, now), true);
    for (const r of replaced) {
      const at = new Date(now);
      if (r.suppressed) await this.instances.setSuppressed(r.id, false, at);
      if (r.shelvedUntil && r.shelvedUntil.getTime() > now)
        await this.instances.unshelve(r.id, at, { by: null, actorId: null });
      if (r.state === 'active')
        await this.instances.dropout(r.id, at, r.lastValue, 'meter_replaced');
    }
    for (const { row, key } of rows) {
      if (key !== null && this.engine.snapshot(key)) continue;
      if (key !== null) this.dropMeta(key, row.id);
      // typically a retired meter: its rule exists but nothing evaluates the meter, the condition did not end
      // (X3Q-P3-02: the pass-3 row of the retired pm-01 took this branch, not the one above)
      toClose.push({
        row,
        reason: 'closed at start-up: the engine did not take it over',
        clearReason: 'rule_removed',
      });
    }
    for (const { row, reason, clearReason } of toClose)
      await this.closeRow(row, reason, now, clearReason);
    // a restored "no meters" notice whose rule now resolves (or no longer exists) is cleared
    for (const s of this.engine.snapshots()) {
      if (
        s.ruleId === 'sys.rule_unresolved' &&
        isActiveState(s.state) &&
        !this.unresolved.has(s.deviceId)
      ) {
        this.handle(this.engine.setRuleUnresolved(s.deviceId, false, now));
      }
    }
    for (const siteId of siteIds) {
      for (const inc of await this.incidents.listOpen(siteId)) {
        // one an interrupted catch-up opened: the repeat run closes it when its alarms cleared (see `runCatchUp`)
        if (this.catchUpHistory && isCatchUpIncidentId(inc.id)) {
          this.deferredIncidentCloses.add(inc.id);
          continue;
        }
        // SQL Server cannot mark an end: it keeps the restart time, as before
        if (!this.incidents.correctEnd) {
          await this.incidents.close(inc.id, new Date(now));
          continue;
        }
        // owner answers 196 and 201: the real end where the rows have it, else the restart, marked approximate
        // (the recheck may still find it: `correctIncidentEnds`)
        const ends: (number | null)[] = [];
        for (const id of (await this.incidents.get(inc.id))?.alarmIds ?? []) {
          const row = await this.instances.get(id);
          ends.push(row ? recordedEnd(row, now) : null);
        }
        const end = incidentEnd(ends, now, inc.startedAt.getTime());
        await this.incidents.close(inc.id, new Date(end.endedAt), end.approximate);
      }
    }
  }

  /** Ends a stored row nothing evaluates: drop-out when active, then a system acknowledgement with the reason. */
  private async closeRow(
    row: AlarmInstanceRecord,
    reason: string,
    now: number,
    clearReason?: string,
  ): Promise<void> {
    const at = new Date(now);
    if (row.state === 'active')
      await this.instances.dropout(
        row.id,
        at,
        row.lastValue,
        ...(clearReason ? [clearReason] : []),
      );
    if (row.acknowledgedAt === null) {
      await this.instances.ack(row.id, { by: 'system', actorId: null, note: reason, at }, null);
    }
  }

  // ------------------------------------------------------------------------------------------ catch-up (D-3)

  /**
   * Once the queue is empty again after a loss: the time from the last sign of life to now goes on the catch-up
   * record. The next start replays it as an older window: history only, next to what is stored already, with no
   * messages and nothing taken over by the running alarms. False = not on record yet, the sign of life stays.
   */
  private async recordLoss(now: number): Promise<boolean> {
    if (!this.catchUpHistory || !this.catchUpDone || this.queue.length > 0 || this.draining)
      return false;
    try {
      const last = await this.readHeartbeat([...this.dirs.keys()]);
      if (last !== null) {
        const from = Math.ceil(last / BUCKET_MS) * BUCKET_MS;
        const to = Math.ceil(now / BUCKET_MS) * BUCKET_MS;
        if (to > from) {
          // the window of an earlier loss in this run grows: one window, not one per beat
          const grown = this.pendingWindows.find(
            (w) =>
              w.to === this.lossEnd &&
              !w.newest &&
              from - w.to <= LOSS_JOIN_MS &&
              to - w.from <= this.catchUpCapMs,
          );
          const win = grown ?? { from, to, truncated: false };
          const before = win.to;
          win.to = to;
          if (!grown) this.pendingWindows.push(win);
          if (!(await this.savePending())) {
            if (grown) win.to = before;
            else this.pendingWindows.splice(this.pendingWindows.indexOf(win), 1);
            return false;
          }
          this.lossEnd = to;
          this.log.warn(
            `alarm records were lost: ${new Date(from).toISOString()} .. ${new Date(to).toISOString()} is on record, ` +
              'restart the API service to replay it from the stored readings (at most its newest 24 hours)',
          );
        }
      }
      this.lostWrites = false;
      return true;
    } catch (e) {
      this.log.warn(`alarm catch-up: the lost time is not on record yet: ${(e as Error).message}`);
      return false;
    }
  }

  /** Stores the sign of life the next start catches up from. Never throws (a missed beat only widens the next window). */
  async writeHeartbeat(at = this.now()): Promise<void> {
    if (this.stalled) return;
    // A write that still waits is not stored. The sign stays before the minute it needs: a replay starts at a whole
    // minute. (All are looked at: a delayed alarm's breach began before the writes queued ahead of it.)
    for (const job of this.queue)
      if (job.type !== 'touch')
        at = Math.min(at, Math.floor(job.since / BUCKET_MS) * BUCKET_MS - 1);
    if (this.lostWrites && !(await this.recordLoss(at))) return;
    // (later than a recorded loss: a window that touched it would be merged with it and replayed as the newest)
    if (this.lossEnd > 0) at = Math.max(at, this.lossEnd + 1);
    for (const siteId of this.dirs.keys()) {
      try {
        await this.settings.put(siteId, HEARTBEAT_KEY, { v: at });
      } catch (e) {
        this.log.warn(`alarm engine heartbeat not stored: ${(e as Error).message}`);
      }
    }
  }

  private async readHeartbeat(siteIds: Iterable<string>): Promise<number | null> {
    let last: number | null = null;
    for (const siteId of siteIds) {
      const v = (await this.settings.get(siteId, HEARTBEAT_KEY))?.value as
        { v?: unknown } | undefined;
      if (typeof v?.v === 'number' && Number.isFinite(v.v) && (last === null || v.v > last))
        last = v.v;
    }
    return last;
  }

  /** Writes one site setting to every site (a failure is logged; the caller decides whether it matters). */
  private async putAll(key: string, value: unknown): Promise<boolean> {
    let ok = true;
    for (const siteId of this.dirs.keys()) {
      try {
        await this.settings.put(siteId, key, value);
      } catch (e) {
        ok = false;
        this.log.warn(`alarm engine setting ${key} not stored: ${(e as Error).message}`);
      }
    }
    return ok;
  }

  /**
   * The newest alarm transition (acknowledge, clear, pick-up) in the short time after the last sign of life: the
   * engine wrote it before it died, so the stop was at least that late. Read before the restore touches rows.
   */
  private async readPriorActivity(): Promise<number | null> {
    try {
      const siteIds = await this.resolver.siteIds();
      const hb = await this.readHeartbeat(siteIds);
      if (hb === null) return null;
      let newest: number | null = null;
      for (const siteId of siteIds) {
        const page = await this.instances.history({
          siteId,
          from: new Date(hb + 1),
          to: new Date(hb + HEARTBEAT_MS + ACTIVITY_MARGIN_MS),
          limit: 1,
        });
        const t = page.items[0]?.time.getTime();
        if (t !== undefined && (newest === null || t > newest)) newest = t;
      }
      return newest;
    } catch (e) {
      this.log.warn(`alarm catch-up: newest alarm time not read: ${(e as Error).message}`);
      return null;
    }
  }

  /** The windows (and owed announcements) an earlier run left on record, from every site. */
  private async readPending(
    siteIds: Iterable<string>,
  ): Promise<{ windows: PendingWindow[]; notify: string[] }> {
    const windows: PendingWindow[] = [];
    const notify = new Set<string>();
    for (const siteId of siteIds) {
      const v = (await this.settings.get(siteId, PENDING_KEY))?.value as
        { windows?: unknown; notify?: unknown } | undefined;
      if (Array.isArray(v?.windows))
        for (const w of v.windows as { from?: unknown; to?: unknown; truncated?: unknown }[])
          if (typeof w?.from === 'number' && typeof w.to === 'number')
            windows.push({ from: w.from, to: w.to, truncated: w.truncated === true });
      if (Array.isArray(v?.notify))
        for (const x of v.notify) if (typeof x === 'string') notify.add(x);
    }
    return { windows, notify: [...notify] };
  }

  /** Puts the unfinished windows and owed announcements on record. False when a site could not store them. */
  private savePending(): Promise<boolean> {
    return this.putAll(PENDING_KEY, {
      windows: this.pendingWindows.map((w) => ({
        from: w.from,
        to: w.to,
        ...(w.truncated ? { truncated: true } : {}),
      })),
      ...(this.pendingNotify.length > 0 ? { notify: this.pendingNotify } : {}),
    });
  }

  /**
   * The windows to replay: the ones an earlier run left on record (each from its original start, so the cap does not
   * move) and the time since the last sign of life. Windows that touch are one; none is longer than the cap.
   * Throws when the settings cannot be read: the start then does not go on (and so writes no new sign of life).
   */
  private async planWindows(now: number): Promise<PendingWindow[]> {
    const sites = [...this.dirs.keys()];
    const hb = await this.readHeartbeat(sites);
    const a = this.priorActivity;
    const stop =
      hb !== null && a !== null && a > hb && a <= hb + HEARTBEAT_MS + ACTIVITY_MARGIN_MS ? a : hb;
    const fresh = planWindow(stop, now, this.catchUpCapMs);
    const pending = await this.readPending(sites);
    this.pendingNotify = pending.notify;
    const all = [...pending.windows];
    if (fresh)
      all.push({ from: fresh.fromMs, to: fresh.toMs, truncated: fresh.truncated, newest: true });
    all.sort((x, y) => x.from - y.from);
    const merged: PendingWindow[] = [];
    for (const w of all) {
      const last = merged[merged.length - 1];
      if (last && w.from <= last.to) {
        last.to = Math.max(last.to, w.to);
        last.truncated = last.truncated || w.truncated;
        last.newest = last.newest || w.newest;
      } else merged.push({ ...w });
    }
    const cap = Math.floor(this.catchUpCapMs / BUCKET_MS) * BUCKET_MS;
    for (const w of merged)
      if (w.to - w.from > cap) {
        this.log.warn(
          `alarm catch-up: a window of ${Math.round((w.to - w.from) / 3_600_000)} h is cut to the newest ${Math.round(cap / 3_600_000)} h`,
        );
        w.from = w.to - cap;
        w.truncated = true;
      }
    return merged;
  }

  /**
   * `catchUp` for each window, a few attempts each. Every window is put on record first; a window that fails stays on
   * record (with the ones behind it) and is tried again at every start. If the windows cannot be put on record this
   * throws: the start does not go on and no new sign of life is written, so the gap is not lost.
   */
  private async runCatchUp(now: number): Promise<void> {
    if (!this.catchUpHistory || this.catchUpDone) return;
    const wins = await this.planWindows(now);
    this.pendingWindows = wins;
    if (wins.length > 0 || this.pendingNotify.length > 0) {
      if (!(await this.savePending()))
        throw new Error('the catch-up windows could not be put on record');
    }
    // every window is tried; one that fails stays on record and does not hold the ones behind it
    this.replayedWindows = [];
    for (const win of [...this.pendingWindows]) {
      let done = false;
      this.applyStarted = false;
      this.holdWindow = false;
      for (let attempt = 1; attempt <= 3 && !this.stopped && !done; attempt++) {
        try {
          await this.catchUp(now, {
            fromMs: win.from,
            toMs: win.to,
            gapMs: now - win.from,
            truncated: win.truncated,
            newest: win.newest === true,
          });
          done = true;
        } catch (e) {
          if (this.stopped) return;
          this.log.error(`alarm catch-up attempt ${attempt} failed: ${(e as Error).message}`);
          // after the apply began a second run would apply twice: the window stays on record for the next start
          if (this.applyStarted) break;
          if (attempt < 3) await sleep(this.catchUpRetryMs);
        }
      }
      if (this.stopped) return;
      if (!done) {
        this.log.error(
          `alarm catch-up gave up for now on ${new Date(win.from).toISOString()} .. ${new Date(win.to).toISOString()}; ` +
            'it stays on record and is tried again at the next start',
        );
        continue;
      }
      // it waits for an older window that is still on record
      if (this.holdWindow) continue;
      this.replayedWindows.push(win);
      try {
        await this.correctIncidentEnds(this.replayedWindows, win);
        // an end proven now waits for an older window: this one is needed again then
        if (this.holdWindow) continue;
      } catch (e) {
        // the window stays on record, so the correction is tried again at the next start
        this.log.error(`alarm catch-up: incident ends not corrected: ${(e as Error).message}`);
        continue;
      }
      this.pendingWindows.splice(this.pendingWindows.indexOf(win), 1);
      await this.savePending();
    }
    await this.announce();
    this.catchUpDone = true;
  }

  /**
   * Owner answers 196 and 201: an end marked approximate is replaced once the recorded minutes give the real end of
   * every alarm of the incident. Only windows before that end (the restart that closed it) say anything about it.
   */
  private async correctIncidentEnds(
    windows: readonly PendingWindow[],
    current: PendingWindow,
  ): Promise<void> {
    const { incidents } = this;
    if (!incidents.correctEnd || !incidents.approximateEnds || windows.length === 0) return;
    const since = new Date(Math.min(...windows.map((w) => w.from)));
    for (const siteId of this.dirs.keys()) {
      for (const inc of await incidents.approximateEnds(siteId, since)) {
        const restart = inc.endedAt!.getTime();
        const before = windows.filter((w) => w.from < restart);
        if (before.length === 0) continue;
        const ends: (number | null)[] = [];
        const open: AlarmInstanceRecord[] = [];
        for (const id of (await incidents.get(inc.id))?.alarmIds ?? []) {
          const row = await this.instances.get(id);
          // on at the restart, cleared later by live readings, or cleared by a recheck that did not see it end:
          // only the recorded minutes can say when it ended
          if (row && (!row.clearedAt || row.clearedAt.getTime() > restart || notSeen(row)))
            open.push(row);
          else ends.push(row ? recordedEnd(row, restart) : null);
        }
        const found = await this.endsFromHistory(open, before);
        for (const row of open) ends.push(found.get(row.id) ?? null);
        const end = incidentEnd(ends, restart, inc.startedAt.getTime());
        // a window still on record that begins before this end could hold an earlier one
        if (end.approximate) continue;
        const waiting = this.pendingWindows.filter((w) => w !== current && w.from < end.endedAt);
        if (waiting.length > 0) {
          // only an end found in this window or after it needs this window again
          if (end.endedAt >= current.from && waiting.some((w) => w.from < current.from))
            this.holdWindow = true;
          continue;
        }
        await incidents.correctEnd(inc.id, new Date(end.endedAt));
        // the incident's end is proven and exact now, so nothing reads these marks again
        for (const row of open)
          if (notSeen(row)) await this.instances.setDetail(row.id, { endNotSeen: false });
      }
    }
  }

  /**
   * When each of these alarms ended according to the stored minutes: a core of its own, holding only them, replays
   * the windows and writes nothing. So the answer does not depend on what the live readings did since.
   */
  private async endsFromHistory(
    rows: readonly AlarmInstanceRecord[],
    windows: readonly PendingWindow[],
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const history = this.catchUpHistory;
    if (!history || rows.length === 0) return out;
    const { replayable } = partitionRules(this.engineRules.values());
    const alarms = rows.flatMap((row) => {
      const engineId = this.engineIdOfRow(row);
      const rule = replayable.find((r) => r.id === engineId);
      // a row raised under other settings cannot be followed with today's
      return rule && this.sameRule(row, engineId!) ? [{ row, rule }] : [];
    });
    for (const win of [...windows].sort((a, b) => a.from - b.from)) {
      // only alarms already on when the window begins (and not yet cleared then)
      const here = alarms.filter(
        (a) =>
          a.row.startedAt.getTime() < win.from &&
          !(a.row.clearedAt && a.row.clearedAt.getTime() <= win.from) &&
          !out.has(a.row.id),
      );
      if (here.length === 0) continue;
      // with the other levels of the same limit: a warning that was raised to alarm level did not end
      const rules = replayable.flatMap((rule) => {
        const devices = here
          .filter((a) => baseRuleId(a.rule.id) === baseRuleId(rule.id))
          .map((a) => a.row.deviceId);
        return devices.length > 0 ? [{ ...rule, deviceIds: [...new Set(devices)] }] : [];
      });
      const core = new AlarmEngineCore({}, { newIncidentId: randomUUID });
      core.setDeviceInfo(this.deviceInfo);
      core.setRules(rules, win.from);
      core.setDisabledDevices(this.retiredIds, win.from);
      const ids = new Map<string, string>();
      const snaps: Partial<InstanceSnapshot>[] = here.map(({ row, rule }) => {
        const level = engineLevel(rule.type, row.level);
        ids.set(`${rule.id}|${row.deviceId}|${level}`, row.id);
        return {
          ruleId: rule.id,
          deviceId: row.deviceId,
          level,
          state: 'active_unacked' as const,
          episode: 1,
          occurrences: 1,
          startedAt: row.startedAt.getTime(),
          priority: row.priority,
          setpoint: row.setpoint,
          tagKey: row.tagKey,
          direction: engineDirection(row.direction),
        };
      });
      core.restore(snaps, win.from);
      const pairs = readPairs(rules);
      const seen = this.seenByWindow.get(win.from);
      if (seen && !win.truncated) await this.markOffBefore(seen, rules, snaps, win.from);
      await replayWindow(
        core,
        { fromMs: win.from, toMs: win.to },
        pairs,
        (from, to) => history.buckets(pairs, new Date(from), new Date(to)),
        (output) => {
          for (const c of output.commands) {
            if (c.kind !== 'upsert' || c.transition?.kind !== 'dropout') continue;
            const id = ids.get(c.instance.key);
            if (id === undefined) continue;
            ids.delete(c.instance.key);
            // a level raised or a rule gone: the condition did not end
            const { note } = c.transition;
            if (note === LEVEL_RAISED_NOTE || note === RULE_REMOVED_NOTE) continue;
            const { key, ruleId, deviceId } = c.instance;
            if (seen && this.seenEnd(seen, key, ruleId, deviceId, c.transition.at))
              out.set(id, c.transition.at);
          }
        },
      );
    }
    return out;
  }

  /** The rule still has the settings the row was raised under: a changed limit would judge its old minutes anew. */
  private sameRule(row: AlarmInstanceRecord, engineId: string): boolean {
    const entry = this.ruleEntries.get(baseRuleId(engineId)) ?? this.ruleEntries.get(engineId);
    return row.ruleRevision === entry?.revision;
  }

  /**
   * The stored minutes show the alarm on up to its end: not a hole and then a normal value, and not an end at the
   * window's start of an alarm the minutes before it already show as ended.
   */
  private seenEnd(
    seen: SeenMinutes,
    key: string,
    ruleId: string,
    deviceId: string,
    at: number,
  ): boolean {
    const rule = this.engineRules.get(ruleId);
    if (!rule || at <= (seen.offBefore.get(key) ?? -Infinity)) return false;
    return seen.before(
      readPairs([{ ...rule, deviceIds: [deviceId] }]),
      at,
      Math.max(1, wholeMinutes(rule.delayOffS) / 60),
    );
  }

  /**
   * Replays the few minutes before a window over the alarms that are on at its start (`snaps`, rules as a replay
   * counts them). One that is off at the end of them, for more than the minutes a hole may hide, ended earlier.
   */
  private async markOffBefore(
    seen: SeenMinutes,
    rules: readonly EngineRule[],
    snaps: readonly Partial<InstanceSnapshot>[],
    from: number,
  ): Promise<void> {
    const history = this.catchUpHistory;
    const on = snaps.filter((s) => rules.some((r) => r.id === s.ruleId));
    if (!history || on.length === 0) return;
    const used = rules.flatMap((rule) => {
      const devices = on.filter((s) => baseRuleId(s.ruleId!) === baseRuleId(rule.id));
      return devices.length > 0
        ? [{ ...rule, deviceIds: [...new Set(devices.map((s) => s.deviceId!))] }]
        : [];
    });
    /** Normal minutes that end an alarm of this rule. */
    const needs = (ruleId: string): number =>
      (used.find((r) => r.id === ruleId)?.delayOffS ?? 0) / 60 + 1;
    const look = Math.max(...used.map((r) => needs(r.id))) + MAX_MISSING_MIN + 1;
    const start = from - look * BUCKET_MS;
    const core = new AlarmEngineCore({}, { newIncidentId: randomUUID });
    core.setDeviceInfo(this.deviceInfo);
    core.setRules(used, start);
    core.setDisabledDevices(this.retiredIds, start);
    core.restore(
      on.filter((s) => (s.startedAt ?? 0) < start),
      start,
    );
    const pairs = readPairs(used);
    const ended = new Map<string, { at: number; ruleId: string }>();
    await replayWindow(
      core,
      { fromMs: start, toMs: from },
      pairs,
      (a, b) => history.buckets(pairs, new Date(a), new Date(b)),
      (out) => {
        for (const c of out.commands) {
          if (c.kind !== 'upsert' || !c.transition) continue;
          const { key, ruleId } = c.instance;
          const { kind, note, at } = c.transition;
          if (kind === 'pickup') ended.delete(key);
          else if (kind === 'dropout' && note !== RULE_REMOVED_NOTE) ended.set(key, { at, ruleId });
        }
      },
    );
    for (const [key, e] of ended) {
      const delay = (needs(e.ruleId) - 1) * BUCKET_MS;
      // normal since before the minutes a hole may hide: the end at the window's start is not the real one
      if (e.at - delay < from - MAX_MISSING_MIN * BUCKET_MS) seen.offBefore.set(key, from + delay);
    }
  }

  /**
   * Closes an incident a recheck wrote: at the last real end of its alarms, else at `at` marked approximate (an
   * alarm still on, its end not known, or a hole before it). SQL Server cannot mark: it closes at `at`, as before.
   */
  private async closeRecheckIncident(id: string, at: Date): Promise<void> {
    if (!this.incidents.correctEnd) {
      await this.incidents.close(id, at);
      return;
    }
    const inc = await this.incidents.get(id);
    if (!inc || inc.endedAt) return;
    const ends: (number | null)[] = [];
    for (const alarmId of inc.alarmIds) {
      const row = await this.instances.get(alarmId);
      ends.push(row ? recordedEnd(row, at.getTime()) : null);
    }
    const end = incidentEnd(ends, at.getTime(), inc.startedAt.getTime());
    await this.incidents.close(id, new Date(end.endedAt), end.approximate);
  }

  private async closeDeferredIncidents(now: number): Promise<void> {
    for (const id of [...this.deferredIncidentCloses]) {
      await this.closeRecheckIncident(id, new Date(now));
      this.deferredIncidentCloses.delete(id);
    }
  }

  /** Sends the announcements owed (alarms found on catch-up that are still active), then clears them from the record. */
  private async announce(): Promise<void> {
    if (this.pendingNotify.length === 0) return;
    // one notification per occurrence: the live engine continues the same episode and never picks it up again
    for (const id of this.pendingNotify) {
      const key = this.idToKey.get(id);
      const s = key ? this.engine.snapshot(key) : undefined;
      const m = key ? this.meta.get(key) : undefined;
      if (!s || !m || !isActiveState(s.state)) continue;
      if (PRIORITY_ORDER[s.priority] < PRIORITY_ORDER[NOTIFY_MIN_PRIORITY]) continue;
      if (NEVER_SENT.has(s.ruleId)) continue;
      const plain = snapshotToDto(s, m, this.names(s.siteId), s.highlighted);
      const dto = { ...plain, detail: { ...plain.detail, ...m.catchUpMark } };
      this.notify(() => this.notifier?.onPickup(dto));
    }
    this.pendingNotify = [];
    await this.savePending();
  }

  /**
   * Start times of the rows an earlier catch-up stored inside the window, by (rule, device, level). Only rows marked
   * `foundOnCatchUp` count: a replay is deterministic, so an interrupted run's rows are met again at the same time,
   * while a row the live engine raised is another occurrence (it may even have cleared a minute before a new breach).
   */
  /**
   * Drops the meta of older windows (their keys end in `#old<from>`) once the write queue holds nothing that needs it.
   * Called after a window, on every error path, and at the start of the next one.
   */
  private sweepOld(): void {
    if (this.oldSuffixes.size === 0 || this.queue.length > 0 || this.draining) return;
    for (const [key, m] of [...this.meta])
      for (const suffix of this.oldSuffixes)
        if (key.endsWith(suffix)) {
          this.dropMeta(key, m.id);
          break;
        }
    this.oldSuffixes.clear();
  }

  /**
   * A stored row of an earlier catch-up whose incident link may be missing (the run died between the row and the
   * link): opens the incident if it is not there (a no-op when it is) and links the row. Both are repeatable.
   */
  private linkStored(inc: IncidentSnapshot, rowId: string, open: boolean): void {
    this.enqueue(`incident link ${inc.id}`, async () => {
      if (open)
        try {
          await this.incidents.create({
            id: inc.id,
            siteId: inc.siteId,
            signature: inc.signature,
            category: inc.category,
            title: inc.title,
            startedAt: new Date(inc.startedAt),
            maxPriority: inc.maxPriority,
          });
        } catch (e) {
          if (!(e instanceof DuplicateError)) throw e;
        }
      await this.incidents.attach(inc.id, rowId, inc.title);
    });
  }

  private async storedStarts(win: CatchUpWindow, every = false): Promise<StoredRows> {
    const out: StoredRows = { starts: new Map(), spans: new Map(), running: new Map() };
    for (const siteId of this.dirs.keys()) {
      let after: AlarmListFilter['after'];
      do {
        const page = await this.instances.list(siteId, {
          view: 'all',
          shelved: 'include',
          // rows from before the window count too: one that was open at its start (or cleared inside it) is a span
          startedFrom: new Date(win.fromMs - 2 * this.catchUpCapMs),
          startedTo: new Date(win.toMs),
          limit: 1000,
          ...(after ? { after } : {}),
        });
        for (const r of page.items) {
          const k = `${r.ruleId ?? ''}|${r.deviceId}|${r.level}`;
          const from = r.startedAt.getTime();
          // Only a clear that was written before this start counts: a row still open is continued by the replay
          // (it may clear and breach again inside the window), and one the restore just closed was open all along.
          const to = r.clearedAt ? r.clearedAt.getTime() : Infinity;
          // (an older window: every row that existed in it, open or not, is a record of that alarm)
          if (to >= win.fromMs && (every || to < (this.firstStartedAt ?? this.startedAt)))
            out.spans.set(k, [
              ...(out.spans.get(k) ?? []),
              { from, to, id: r.id, incident: r.incidentId },
            ]);
          if (
            !every &&
            r.clearedAt === null &&
            from >= win.fromMs &&
            r.detail?.['foundOnCatchUp'] !== true
          )
            out.running.set(k, [
              ...(out.running.get(k) ?? []),
              { at: from, id: r.id, incident: r.incidentId, open: true },
            ]);
          if (r.detail?.['foundOnCatchUp'] === true && from >= win.fromMs - REPLAY_TICK_MS)
            out.starts.set(k, [
              ...(out.starts.get(k) ?? []),
              { at: from, id: r.id, incident: r.incidentId, open: r.clearedAt === null },
            ]);
        }
        after = page.next ?? undefined;
      } while (after);
    }
    return out;
  }

  /**
   * Waits until the write queue is empty, at most `catchUpDrainMs` (a database that is down must not hold the
   * start). Throws when the service is stopping (what is left is flushed at stop) or when the wait ran out.
   */
  private async drainAll(): Promise<void> {
    const until = Date.now() + this.catchUpDrainMs;
    while (this.queue.length > 0 || this.draining) {
      if (this.stopped) throw new Error('the service is stopping');
      const left = until - Date.now();
      if (left <= 0)
        throw new Error('the alarm writes did not finish in time (database slow or down)');
      await this.flush(Math.min(5000, left));
    }
    if (this.stopped) throw new Error('the service is stopping');
  }

  /**
   * Evaluates the rules over the time the engine was not running, from the stored 1-minute history, and applies what
   * the live engine would have done: alarms raised at their real start time, alarms cleared at their real end time,
   * every new row marked `foundOnCatchUp` in its detail. Alarms open before the stop are continued, not repeated.
   * Called once at start, after the restore.
   *
   * Two phases, so a failure can be retried safely: (1) the whole window is read and replayed on a private core and
   * the result is only collected; a failed read throws here and nothing has been applied. (2) The collected output is
   * applied in batches (the queue is empty before a key's next pick-up and between batches), the live engine takes
   * over the final state, and the run is marked done. A stop in either phase throws: no hand-off and no new stop
   * time, so the next start replays the window again. It skips a pick-up that an earlier catch-up already stored
   * (same rule, device, level, same start) with everything that belongs to its episode.
   */
  async catchUp(now = this.now(), given?: CatchUpWindow): Promise<CatchUpReport | null> {
    // `given` is a window on record; without one the next planned window is replayed (no record is kept)
    const history = this.catchUpHistory;
    if (!history || (this.catchUpDone && !given)) return null;
    if (this.rebuildP) await this.rebuildP;
    this.sweepOld();
    const planned = given ? undefined : (await this.planWindows(now))[0];
    const win =
      given ??
      (planned
        ? {
            fromMs: planned.from,
            toMs: planned.to,
            gapMs: now - planned.from,
            truncated: planned.truncated,
            newest: planned.newest === true,
          }
        : undefined);
    if (!win) return null;
    const { replayable, skipped } = partitionRules(this.engineRules.values());
    const skippedOut: Record<string, number> = {};
    for (const [type, n] of skipped) skippedOut[type] = n;
    const base = { window: win, rules: replayable.length, skipped: skippedOut };
    const skipNote = [...skipped]
      .map(([t, n]) => `${t} x${n} (${SKIPPED_REASON[t] ?? 'not evaluable from history'})`)
      .join('; ');
    const span = `${new Date(win.fromMs).toISOString()} .. ${new Date(win.toMs).toISOString()}`;
    if (replayable.length === 0) {
      this.lastCatchUp = { ...base, rows: 0, raised: 0, cleared: 0 };
      this.log.log(`alarm catch-up ${span}: no rule can be replayed from history`);
      return this.lastCatchUp;
    }
    const [windowS, quietS] = await Promise.all([
      this.systemSettings.get('incident_window_s'),
      this.systemSettings.get('incident_quiet_s'),
    ]);
    // a second core with the live rules and the live open alarms: the alarm logic is the same code, only time differs
    const core = new AlarmEngineCore({}, { newIncidentId: randomUUID });
    core.configure({ incidentWindowS: windowS, incidentQuietS: quietS });
    core.setDeviceInfo(this.deviceInfo);
    core.setRules(replayable, win.fromMs);
    core.setDisabledDevices(this.retiredIds, win.fromMs);
    const ids = new Set(replayable.map((r) => r.id));
    // Only the newest window (the one ending at this start) continues from what is open now. An older window that an
    // earlier run left on record starts from nothing and writes its rows under keys of its own: today's open alarms
    // were not open then, and the live engine must not be handed the state of a time that has passed.
    // (by what planned it, not by the clock: a restart within the same minute, or a clock that went back, leaves a
    // recorded window ending now, and it is still an old one)
    const newest = win.newest === true;
    const oldSuffix = `#old${win.fromMs}`;
    /**
     * Owner answer 182, old windows only: an alarm on now that was on before the window is watched too. `split`
     * holds the ones the data shows ended and came back; their real times go on the live record and a new one.
     */
    const watched = new Map(
      newest
        ? []
        : this.engine
            .snapshots()
            .filter(
              (s) => ids.has(s.ruleId) && isActiveState(s.state) && (s.startedAt ?? 0) < win.fromMs,
            )
            .map((s) => [s.key, s] as const),
    );
    if (watched.size > 0) core.restore([...watched.values()], win.fromMs);
    const split = new Set<string>();
    const applied = (key: string): string =>
      newest || split.has(key) ? key : `${key}${oldSuffix}`;
    /** The live engine still has the alarm the window began with. */
    const stillOpen = (key: string): boolean => {
      const live = this.engine.snapshot(key);
      return !!live && isActiveState(live.state) && live.startedAt === watched.get(key)?.startedAt;
    };
    if (newest)
      core.restore(
        // Only alarms that began before the window: one that began inside it was written by an earlier, interrupted
        // run of this window; the replay meets it again at its own start (the same-start check) and must not
        // start from it, or it would clear that alarm before it began.
        this.engine.snapshots().filter((s) => ids.has(s.ruleId) && (s.startedAt ?? 0) < win.fromMs),
        win.fromMs,
      );

    const outputs: EngineOutput[] = [];
    let rows: number;
    let raised = 0;
    let cleared = 0;
    const raisedKeys = new Set<string>();
    const deadBefore = this.deadLetters;
    const droppedBefore = this.droppedState;
    this.catchingUp = true;
    this.replayCore = core;
    this.applyStarted = false;
    if (!newest) this.oldSuffixes.add(oldSuffix);
    try {
      // phase 1: read and replay everything; apply nothing
      const stored = await this.storedStarts(win, !newest);
      const pairs = readPairs(replayable);
      const seen = new SeenMinutes();
      // the minutes just before the window: an end at its start is real only when they are there. A window cut to
      // the newest 24 hours has none: what came before the cut was never looked at.
      if (!win.truncated) {
        const off = Math.max(1, ...replayable.map((r) => r.delayOffS / 60 + 1));
        const since = win.fromMs - (off + MAX_MISSING_MIN) * 60_000;
        seen.add(await history.buckets(pairs, new Date(since), new Date(win.fromMs)));
      }
      this.seenByWindow.set(win.fromMs, seen);
      this.recheckFrom = win.fromMs;
      if (!win.truncated) {
        const on = this.engine
          .snapshots()
          .filter(
            (s) => ids.has(s.ruleId) && isActiveState(s.state) && (s.startedAt ?? 0) < win.fromMs,
          );
        await this.markOffBefore(seen, replayable, on, win.fromMs);
      }
      rows = (
        await replayWindow(
          core,
          win,
          pairs,
          async (from, to) => {
            if (this.stopped) throw new Error('the service is stopping');
            const got = await history.buckets(pairs, new Date(from), new Date(to));
            seen.add(got);
            return got;
          },
          (out) => outputs.push(out),
        )
      ).rows;

      /** When each split alarm really ended and came back, and the row it had. */
      const splits = new Map<string, { oldId: string; endAt: number; returnAt: number }>();
      for (const [key, before] of watched) {
        const after = core.snapshot(key);
        // ended and came back; otherwise the record stays as it is (today's behaviour)
        if (!after || !endedAndCameBack(after, win.fromMs) || !stillOpen(key)) continue;
        let endAt: number | undefined;
        let returnAt: number | undefined;
        for (const out of outputs)
          for (const c of out.commands) {
            if (c.kind !== 'upsert' || c.instance.key !== key || !c.transition) continue;
            if (c.transition.kind === 'dropout') endAt ??= c.transition.at;
            else if (c.transition.kind === 'pickup' && endAt !== undefined)
              returnAt = c.transition.at;
          }
        const oldId = this.meta.get(key)?.id;
        if (endAt === undefined || returnAt === undefined || !oldId) continue;
        if (!this.seenEnd(seen, key, before.ruleId, before.deviceId, endAt)) continue;
        const row = await this.instances.get(this.rowOf(oldId));
        if (row && !this.sameRule(row, before.ruleId)) continue;
        // an older window still on record could hold an earlier end: it goes first, this one waits for it
        const started = before.startedAt ?? 0;
        if (this.pendingWindows.some((w) => w.from < win.fromMs && w.to > started)) {
          this.holdWindow = true;
          continue;
        }
        // the new record stays shelved under the operator's own name and note
        if (row?.shelvedUntil && !this.shelfInfo.has(key))
          this.shelfInfo.set(key, {
            by: row.shelvedBy ?? 'system',
            actorId: null,
            note: row.shelveNote ?? '',
          });
        split.add(key);
        splits.set(key, { oldId: this.rowOf(oldId), endAt, returnAt });
      }
      // when each pick-up of the replay really ended (not by the end of the window)
      const ends = new Map<EngineCommand, EpisodeEnd>();
      const on = new Map<string, EngineCommand>();
      for (const out of outputs)
        for (const c of out.commands) {
          if (c.kind !== 'upsert' || !c.transition) continue;
          if (c.transition.kind === 'pickup') on.set(c.instance.key, c);
          if (c.transition.kind !== 'dropout') continue;
          const pickup = on.get(c.instance.key);
          on.delete(c.instance.key);
          const { note, at } = c.transition;
          if (pickup && note !== END_NOT_KNOWN_NOTE && note !== RULE_REMOVED_NOTE)
            ends.set(pickup, { instance: c.instance, at, raised: note === LEVEL_RAISED_NOTE });
        }

      // phase 2: apply
      this.applyStarted = true;
      this.catchUpMark = {
        foundOnCatchUp: true,
        catchUpWindow: {
          from: new Date(win.fromMs).toISOString(),
          to: new Date(win.toMs).toISOString(),
          ...(win.truncated ? { truncated: true } : {}),
        },
      };
      const last = new Map<string, InstanceSnapshot>();
      const dup = new Set<string>();
      /** The key of an alarm's stored rows in `stored`. */
      const storedKey = (s: InstanceSnapshot): string => {
        const entry = this.ruleEntries.get(baseRuleId(s.ruleId)) ?? this.ruleEntries.get(s.ruleId);
        return `${entry?.dbRuleId ?? ''}|${s.deviceId}|${dbLevel(s.ruleType, s.level)}`;
      };
      /** The stored row of a replayed pick-up: `link` rows came from an earlier catch-up (their incident link may be missing). */
      const isStored = (
        s: InstanceSnapshot,
        at: number,
        startsOnly = false,
        /** When the replayed alarm ended: a row that began only then or later is not this one. */
        endedAt = Infinity,
      ): { id: string | null; link: boolean; open: boolean; incident: string | null } | null => {
        const k = storedKey(s);
        const near = stored.starts.get(k)?.find((r) => Math.abs(r.at - at) <= REPLAY_TICK_MS);
        const found = (r: { id: string; incident: string | null }, open: boolean) => ({
          id: r.id,
          link: r.incident === null,
          open,
          incident: r.incident,
        });
        if (near) return found(near, near.open);
        // inside a stored row's span (start to clear): the same alarm, seen again by a repeat run that restored
        // from rows an interrupted run had already cleared
        // (from the start of the minute the row began in: the replay knows its alarms only to the minute, and a
        // window kept after a full queue holds rows the live engine stored with their seconds)
        const delay = this.engineRules.get(s.ruleId)?.delayOnS ?? 0;
        // (with a delay it stamps the start of the last minute the delay needed, the live engine the moment the
        // delay ran out: up to one minute later, never more, so a second alarm, a whole quiet minute away, is not met)
        const early = delay > 0 ? BUCKET_MS : 0;
        const began = (ms: number) => Math.floor(ms / BUCKET_MS) * BUCKET_MS - early;
        // an alarm the live engine stored in the window and that is still on: the same row, its incident stays. The
        // replay may stamp it a minute later (a minute that held both sides of the limit); any later is taken as
        // another alarm
        const running = stored.running
          .get(k)
          ?.find(
            (r) => r.at < endedAt && at >= began(r.at) && at < began(r.at) + early + 2 * BUCKET_MS,
          );
        if (running) return found(running, true);
        const span = startsOnly
          ? undefined
          : stored.spans.get(k)?.find((sp) => at >= began(sp.from) && at <= sp.to);
        // (stored, but its incident write was given up or never ran: it is linked now)
        return span ? found(span, false) : null;
      };
      // Incident ids of a replay are derived from what the incident is, so a repeat run meets the incident an
      // interrupted run opened (opening it again is a no-op) and links the rows that never got their link.
      const incidentIds = new Map<string, string>();
      const incId = (inc: IncidentSnapshot): string => {
        let id = incidentIds.get(inc.id);
        if (!id) {
          const h = createHash('sha1')
            .update(`catchup-incident|${inc.siteId}|${inc.signature}|${inc.startedAt}`)
            .digest('hex');
          id = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
          incidentIds.set(inc.id, id);
        }
        return id;
      };
      // An incident of this replay of which one alarm is stored under an incident already (the live engine's) is
      // that incident: the others join it, and it is not opened a second time nor closed by the replay.
      const joined = new Set<string>();
      const standing = new Map<string, string>();
      for (const out of outputs)
        for (const c of out.commands) {
          if (c.kind === 'upsert' && c.transition?.kind === 'pickup') {
            const { key } = c.instance;
            const hit = isStored(c.instance, c.transition.at, split.has(key), ends.get(c)?.at);
            if (hit?.incident) standing.set(key, hit.incident);
            else standing.delete(key);
          } else if (c.kind === 'incident' && c.alarmKey) {
            const stands = standing.get(c.alarmKey);
            if (stands === undefined || incidentIds.has(c.incident.id)) continue;
            incidentIds.set(c.incident.id, stands);
            joined.add(stands);
          }
        }
      /**
       * Stored rows without an incident that lie inside a replayed alarm, by engine key. The minute readings can show
       * one alarm where there were several: the later ones are never met, so they join the incident of that one.
       */
      const covered = new Map<string, string[]>();
      /** Stored rows of deduped pick-ups, by engine key: still to be linked to their incident. */
      const dupRow = new Map<string, string>();
      /** Keys of open stored rows that already have their incident: no incident command is applied for them. */
      const incidentSkip = new Set<string>();
      /** Incidents whose open was held back with its member: the first member that is stored opens them. */
      const heldOpen = new Set<string>();
      // never more waiting commands than a quarter of the queue ceiling
      const batch = Math.max(1, Math.min(CATCHUP_APPLY_BATCH, Math.floor(this.limits.hardCap / 4)));
      let sinceDrain = 0;
      // set when the writes could not keep up: what was applied is handed over, the rest stays on record
      let incomplete: Error | undefined;
      /** Keys with episodes handled since the queue last drained. */
      const touched = new Set<string>();
      for (const out of outputs) {
        if (this.stopped) throw new Error('the service is stopping');
        const lastNow: [string, InstanceSnapshot][] = [];
        const links: { inc: IncidentSnapshot; row: string; open: boolean }[] = [];
        const commands: EngineCommand[] = [];
        for (const c of out.commands) {
          if (c.kind === 'incident') {
            const theirs = joined.has(incId(c.incident));
            // (not the alarm's own row: that one is handled below)
            for (const id of (c.alarmKey && covered.get(c.alarmKey)) || [])
              if (id !== dupRow.get(c.alarmKey!))
                links.push({
                  inc: { ...c.incident, id: incId(c.incident) },
                  row: id,
                  open: !theirs,
                });
            if (c.alarmKey) covered.delete(c.alarmKey);
            const row = c.alarmKey ? dupRow.get(c.alarmKey) : undefined;
            // a member that is not written (its record stays as it is) must not open an incident with nobody in it
            if (
              c.alarmKey &&
              ((watched.has(c.alarmKey) && !split.has(c.alarmKey)) || (dup.has(c.alarmKey) && !row))
            ) {
              if (c.op === 'open') heldOpen.add(c.incident.id);
              continue;
            }
            if (c.alarmKey && dup.has(c.alarmKey)) {
              if (row)
                links.push({
                  inc: { ...c.incident, id: incId(c.incident) },
                  row,
                  open: !theirs && (c.op === 'open' || heldOpen.delete(c.incident.id)),
                });
              // (its open is done: the incident exists; attaches and closes of other members still apply below)
              continue;
            }
            // that row keeps the incident it has (the others of its group join it, see `joined`)
            if (c.alarmKey && incidentSkip.has(c.alarmKey)) continue;
            const first = c.alarmKey !== undefined && heldOpen.delete(c.incident.id);
            commands.push({
              ...c,
              ...(theirs ? { op: 'attach' as const } : first ? { op: 'open' as const } : {}),
              incident: { ...c.incident, id: incId(c.incident) },
              ...(c.alarmKey ? { alarmKey: applied(c.alarmKey) } : {}),
            });
            continue;
          }
          const key = c.instance.key;
          // watched and not ended-and-returned: nothing of it is written
          if (watched.has(key) && !split.has(key)) continue;
          if (c.transition?.kind === 'pickup') {
            const from = Math.floor(c.transition.at / BUCKET_MS) * BUCKET_MS;
            const to = ends.get(c)?.at ?? win.toMs;
            covered.set(
              key,
              (stored.spans.get(storedKey(c.instance)) ?? [])
                .filter((sp) => sp.incident === null && sp.from >= from && sp.from < to)
                .map((sp) => sp.id),
            );
            // a return of a split alarm lies inside the open row's own span: only an earlier run's row matches it
            const end = ends.get(c);
            const hit = isStored(c.instance, c.transition.at, split.has(key), end?.at);
            // (in an older window only a row no live alarm tracks: one the live engine holds is not touched)
            if (hit?.open && hit.id && (newest || !this.idToKey.has(hit.id))) {
              // the stored row is still open: only this pick-up is skipped; the rest of the episode (its clear, a
              // later extreme) goes on that row, which the key's meta now points at
              const k = applied(key);
              let m = this.meta.get(k);
              if (m && m.id === hit.id) m.episode = c.instance.episode;
              else {
                m = this.newMeta(newest ? c.instance : { ...c.instance, key: k });
                this.remapId(k, m.id, hit.id);
                m.supersedes = undefined;
              }
              dup.delete(key);
              dupRow.delete(key);
              if (!hit.link) incidentSkip.add(key);
              else incidentSkip.delete(key);
              lastNow.push([key, c.instance]);
              continue;
            }
            if (hit) {
              dup.add(key);
              if (hit.link && hit.id) dupRow.set(key, hit.id);
              else dupRow.delete(key);
              continue;
            }
            // The database keeps one open row per alarm. Owner answers 162 and 195: an old occurrence that was over
            // by the end of the window is stored as history beside it; one still on then is skipped (answer 152).
            // The same in the newest window for one that had ended before the row the live engine stored there began:
            // on that row, its end would clear the later alarm.
            const ruleKey = storedKey(c.instance);
            const beside = newest
              ? end !== undefined && !!stored.running.get(ruleKey)?.some((r) => r.at >= end.at)
              : isActiveState(this.engine.snapshot(key)?.state ?? 'normal');
            if (!split.has(key) && beside) {
              dup.add(key);
              dupRow.delete(key);
              if (end && this.instances.storeCleared) {
                const { ruleId, deviceId } = end.instance;
                const unseen = !this.seenEnd(seen, key, ruleId, deviceId, end.at);
                const under = newest ? `${key}#beside` : applied(key);
                dupRow.set(key, this.storeHistory(under, c, { ...end, unseen }));
                raised += 1;
                cleared += 1;
              }
              continue;
            }
            dup.delete(key);
            dupRow.delete(key);
            incidentSkip.delete(key);
            raised += 1;
            raisedKeys.add(applied(key));
          } else if (dup.has(key)) continue;
          else if (c.transition?.kind === 'dropout') cleared += 1;
          lastNow.push([key, c.instance]);
          commands.push(newest ? c : { ...c, instance: { ...c.instance, key: applied(key) } });
        }
        const frames = newest
          ? out.frames.filter((f) => f.type !== 'alarm_counts' && !dup.has(f.alarm.key))
          : [];
        // A write looks its row up by the key's newest episode. A new pick-up of a key whose earlier episode is still
        // waiting in the queue would take that drop-out for itself and merge the two rows: write them first.
        try {
          if (
            commands.some(
              (c) =>
                c.kind === 'upsert' &&
                c.transition?.kind === 'pickup' &&
                touched.has(c.instance.key),
            )
          ) {
            await this.drainAll();
            touched.clear();
          }
        } catch (e) {
          if (this.stopped) throw e;
          incomplete = e as Error;
          break;
        }
        for (const l of links) this.linkStored(l.inc, l.row, l.open);
        // only now is this output applied: it joins the state handed over
        for (const [k, snap] of lastNow) last.set(k, snap);
        for (const c of commands) if (c.kind === 'upsert') touched.add(c.instance.key);
        this.replaying = true;
        this.replayingOld = !newest;
        try {
          this.handle({ commands, frames });
        } finally {
          this.replaying = false;
          this.replayingOld = false;
        }
        sinceDrain += commands.length;
        // the write queue has a ceiling: let it drain before it can overflow and drop rows
        if (sinceDrain >= batch) {
          sinceDrain = 0;
          touched.clear();
          try {
            await this.drainAll();
          } catch (e) {
            if (this.stopped) throw e;
            incomplete = e as Error;
            break;
          }
        }
      }
      if (newest) {
        // the live engine takes over the state the replay ended in (open alarms, their episodes and extremes)
        const final = new Map<string, Partial<InstanceSnapshot>>();
        for (const [key, snap] of last)
          if (this.engine.snapshot(key) || snap.state !== 'normal') final.set(key, snap);
        // (only what was applied: the rows of the rest are not written, so the live engine must not know them)
        if (!incomplete)
          for (const snap of core.snapshots())
            if (this.engine.snapshot(snap.key) || snap.state !== 'normal')
              final.set(snap.key, snap);
        for (const key of dup) final.delete(key);
        this.handOver(final, incidentIds, now);
      } else if (split.size > 0) {
        // the alarm is on under its new start: the live engine continues that one
        const final = new Map<string, Partial<InstanceSnapshot>>();
        for (const key of split) {
          const snap = incomplete ? last.get(key) : core.snapshot(key);
          const live = this.engine.snapshot(key);
          if (snap && (snap.startedAt ?? 0) >= win.fromMs && live && isActiveState(live.state))
            final.set(key, await this.withLaterFacts(snap, splits.get(key)!));
        }
        this.handOver(final, incidentIds, now);
      }
      if (incomplete) throw incomplete;
      await this.moveToNewRows(splits);
      // incidents are not restored (AD-B4): the ones the replay left open are closed, as at any start
      for (const inc of core.openIncidents()) {
        const id = incidentIds.get(inc.id) ?? incId(inc);
        if (joined.has(id)) continue;
        const endAt = new Date(newest ? now : win.toMs);
        this.enqueue(`incident close ${id}`, () => this.closeRecheckIncident(id, endAt));
        this.deferredIncidentCloses.delete(id);
      }
    } finally {
      // whatever an older window left behind (an error path) goes as soon as its writes are done
      this.sweepOld();
      this.catchingUp = false;
      this.replayCore = undefined;
      this.catchUpMark = null;
      if (this.rebuildAfterCatchUp) {
        this.rebuildAfterCatchUp = false;
        void this.requestRebuild();
      }
    }
    // rows first: the window leaves the record only when the queue is empty and nothing was lost
    await this.drainAll();
    if (this.deadLetters > deadBefore || this.droppedState > droppedBefore)
      throw new Error(
        'some rows could not be stored; the window stays on record and is replayed at the next start',
      );
    // the announcements are owed from now on (kept on record until sent)
    if (newest) {
      for (const key of raisedKeys) {
        const m = this.meta.get(key);
        if (m && !this.pendingNotify.includes(m.id)) this.pendingNotify.push(m.id);
      }
    } else {
      // an older window is only stored: its keys are done with, nothing is announced for it
      this.sweepOld();
    }
    this.lastCatchUp = { ...base, rows, raised, cleared };
    this.log.log(
      `alarm catch-up ${span}${win.truncated ? ' (outage longer than the cap: newest part only)' : ''}: ` +
        `${replayable.length} rules replayed, ${rows} stored minutes, ${raised} alarms raised, ${cleared} cleared` +
        (skipNote ? `; not replayed: ${skipNote}` : ''),
    );
    return this.lastCatchUp;
  }

  /** An acknowledgement or a worse peak of the old row that came after the return is the running alarm's. */
  private async withLaterFacts(
    snap: Partial<InstanceSnapshot>,
    split: { oldId: string; returnAt: number },
  ): Promise<Partial<InstanceSnapshot>> {
    const row = await this.instances.get(split.oldId);
    if (!row) return snap;
    let out = snap;
    const acked = row.acknowledgedAt?.getTime();
    if (acked !== undefined && acked >= split.returnAt && row.acknowledgedBy !== 'system') {
      const m = snap.key ? this.meta.get(snap.key) : undefined;
      if (m) m.ack = { at: acked, by: row.acknowledgedBy, note: row.ackNote };
    }
    const at = row.extremeAt?.getTime();
    const value = row.extremeValue;
    if (at !== undefined && at >= split.returnAt && value !== null) {
      const now = out.extremeValue ?? null;
      if (now === null || (out.direction === 'low' ? value < now : value > now))
        out = { ...out, extremeValue: value, extremeAt: at, extremePhase: row.extremePhase };
    }
    return out;
  }

  /** The same move in the database, once both rows are written. */
  private async moveToNewRows(
    splits: ReadonlyMap<string, { oldId: string; endAt: number; returnAt: number }>,
  ): Promise<void> {
    if (!this.instances.moveSince || splits.size === 0) return;
    await this.drainAll();
    for (const [key, split] of splits) {
      const newId = this.meta.get(key)?.id;
      const row = await this.instances.get(split.oldId);
      if (!newId || !row) continue;
      // a worst value read after the first end is not the closed record's: it gets its own back
      const peak = (row.extremeAt?.getTime() ?? 0) > split.endAt;
      await this.instances.moveSince(
        split.oldId,
        this.rowOf(newId),
        new Date(split.returnAt),
        peak ? await this.peakUntil(row, split.endAt) : null,
      );
    }
  }

  /** The worst value of an alarm from its start to `endAt`, read again from the stored minutes. */
  private async peakUntil(row: AlarmInstanceRecord, endAt: number): Promise<AlarmPeak | null> {
    const history = this.catchUpHistory;
    const engineId = this.engineIdOfRow(row);
    const rule = partitionRules(this.engineRules.values()).replayable.find(
      (r) => r.id === engineId,
    );
    if (!history || !rule) return null;
    const rules = [{ ...rule, deviceIds: [row.deviceId] }];
    const from = Math.floor(row.startedAt.getTime() / 60_000) * 60_000 - rule.delayOnS * 1000;
    const core = new AlarmEngineCore({}, { newIncidentId: randomUUID });
    core.setDeviceInfo(this.deviceInfo);
    core.setRules(rules, from);
    const pairs = readPairs(rules);
    const key = `${rule.id}|${row.deviceId}|${engineLevel(rule.type, row.level)}`;
    let peak: AlarmPeak | null = null;
    let ended = false;
    await replayWindow(
      core,
      { fromMs: from, toMs: endAt + 60_000 },
      pairs,
      (a, b) => history.buckets(pairs, new Date(a), new Date(b)),
      (out) => {
        for (const c of out.commands) {
          if (ended || c.kind !== 'upsert' || c.instance.key !== key) continue;
          const { extremeValue, extremeAt, extremePhase } = c.instance;
          if (extremeValue !== null && extremeAt !== null)
            peak = { value: extremeValue, at: new Date(extremeAt), phase: dbPhase(extremePhase) };
          ended = c.transition?.kind === 'dropout';
        }
      },
    );
    return peak;
  }

  /** Gives the live engine the state a recheck ended in. */
  private handOver(
    final: Map<string, Partial<InstanceSnapshot>>,
    incidentIds: ReadonlyMap<string, string>,
    now: number,
  ): void {
    for (const [key, snap] of final)
      if (snap.incidentId && incidentIds.has(snap.incidentId))
        final.set(key, { ...snap, incidentId: incidentIds.get(snap.incidentId) as string });
    // an operator acknowledged the row during the hand-over: the state we hand over says so too
    for (const [key, snap] of final) {
      if (!this.meta.get(key)?.ack) continue;
      if (snap.state === 'active_unacked') final.set(key, { ...snap, state: 'active_acked' });
      else if (snap.state === 'rtn_unacked') final.set(key, { ...snap, state: 'normal' });
    }
    this.handle(this.engine.restore([...final.values()], now), true);
  }

  /**
   * Owner answers 162 and 195: an occurrence that is over, of an alarm that is on now. History only: written
   * cleared and acknowledged by the system as superseded (the rule for any older occurrence), no message.
   * Returns the row's id.
   */
  private storeHistory(
    key: string,
    pickup: EngineCommand & { kind: 'upsert' },
    end: EpisodeEnd & { unseen: boolean },
  ): string {
    const at = pickup.transition!.at;
    const m = this.newMeta({ ...pickup.instance, key });
    // without the mark a kill here leaves a row the next run does not know as its own
    if (this.catchUpMark) m.catchUpMark = this.catchUpMark;
    const { extremeAt } = end.instance;
    const input = {
      ...this.pickupInput({ ...end.instance, key, lastValue: pickup.instance.lastValue }, m, at),
      ...(extremeAt === null ? {} : { extremeAt: new Date(extremeAt) }),
    };
    if (end.unseen) input.detail = { ...input.detail, endNotSeen: true };
    this.enqueue(`history ${key}`, async () => {
      await this.instances.storeCleared!(
        input,
        new Date(end.at),
        end.raised ? 'raised_to_alarm' : undefined,
      );
      await this.instances.ack(
        m.id,
        { by: 'system', actorId: null, note: 'superseded by a new pick-up', at: new Date(end.at) },
        null,
      );
    });
    return m.id;
  }

  // ------------------------------------------------------------------------------------------ meta

  private setMeta(key: string, engineRuleId: string, deviceId: string, m: Meta): void {
    this.meta.set(key, m);
    this.idToKey.set(m.id, key);
    const g = `${engineRuleId}|${deviceId}`;
    let set = this.groups.get(g);
    if (!set) this.groups.set(g, (set = new Set()));
    set.add(key);
  }

  private dropMeta(key: string, id: string): void {
    this.meta.delete(key);
    this.unstored.delete(id);
    this.idToKey.delete(id);
    this.published.delete(key);
    const g = key.slice(0, key.lastIndexOf('|'));
    const set = this.groups.get(g);
    if (set) {
      set.delete(key);
      if (set.size === 0) this.groups.delete(g);
    }
  }

  private newMeta(s: InstanceSnapshot): Meta {
    const entry = this.ruleEntries.get(baseRuleId(s.ruleId)) ?? this.ruleEntries.get(s.ruleId);
    const old = this.meta.get(s.key);
    if (old) this.idToKey.delete(old.id);
    // a row that never reached the database cannot be superseded (and its mark is spent with its meta)
    const oldStored = old !== undefined && !this.unstored.has(old.id);
    if (old) this.unstored.delete(old.id);
    const m: Meta = {
      id: randomUUID(),
      episode: s.episode,
      dbRuleId: entry?.dbRuleId ?? old?.dbRuleId ?? null,
      kind: entry?.kind ?? old?.kind ?? s.ruleType,
      unit: entry?.unit ?? old?.unit ?? '',
      ruleRevision: entry?.revision ?? old?.ruleRevision ?? 1,
      ...(entry?.nominal !== undefined ? { nominal: entry.nominal } : {}),
      ack: null,
      ...(old && oldStored ? { supersedes: old.id } : {}),
      persisted: {
        extreme: null,
        priority: s.priority,
        lastValue: null,
        chattering: false,
        ruleName: s.ruleName,
      },
    };
    this.setMeta(s.key, s.ruleId, s.deviceId, m);
    return m;
  }

  /** Alarm row id -> engine facts of a live alarm (REST list: occurrences and highlight come from the engine). */
  liveOf(alarmId: string): { occurrences: number; highlighted: boolean } | undefined {
    const key = this.idToKey.get(alarmId);
    const s = key ? this.engine.snapshot(key) : undefined;
    return s ? { occurrences: s.occurrences, highlighted: s.highlighted } : undefined;
  }

  /** Device and path names for DTOs of one site (from the cached directory). */
  names(siteId: string): DtoNames {
    const dir = this.dirs.get(siteId);
    return {
      deviceName: (id) => dir?.devices.get(id)?.name ?? null,
      nodePath: (id) => (dir ? this.resolver.nodePath(dir, id) : null),
      knownDevice: (id) => dir?.devices.has(id) ?? false,
    };
  }

  // ------------------------------------------------------------------------------------------ operator actions

  /**
   * Runs an operator action on the live engine and, while a catch-up replays, on the replay core as well, so the
   * hand-off keeps it. An alarm only the replay knows (found on catch-up) is answered by the replay core.
   */
  private both(
    key: string,
    fn: (c: AlarmEngineCore) => EngineOutput & { ok: boolean },
  ): EngineOutput & { ok: boolean } {
    const main = fn(this.engine);
    const rc = this.replayCore;
    // only when the replay core is at the same row (episode) the operator acted on
    if (!rc || rc.snapshot(key)?.episode !== this.meta.get(key)?.episode) return main;
    const r = fn(rc);
    if (main.ok || !r.ok) return main;
    return { ...r, frames: r.frames.filter((f) => f.type !== 'alarm_counts') };
  }

  /**
   * Tells the engine that a REST call acknowledged the row (the row is already stored). The ack info goes on the
   * live meta first so the frame carries it.
   */
  applyAck(
    alarmId: string,
    actor: { by: string; actorId: string | null },
    note: string | null,
    at = this.now(),
  ): void {
    const key = this.idToKey.get(alarmId);
    const m = key ? this.meta.get(key) : undefined;
    if (!key || !m) return;
    m.ack = { at, by: actor.by, note };
    this.handle(
      this.both(key, (c) => c.ack(key, at, actor.actorId, note)),
      true,
    );
  }

  /**
   * Shelves a live alarm for an operator (B2.6a1). The engine applies it (counts, frame, `shelve` transition) and the
   * write goes through the queue like every engine change; `flush` waits for it. False when the alarm is not live or
   * cannot be shelved (cleared and acknowledged, or suppressed).
   */
  async applyShelve(
    alarmId: string,
    actor: { by: string; actorId: string | null },
    minutes: number,
    note: string,
  ): Promise<false | { stored: boolean }> {
    const key = this.idToKey.get(alarmId);
    const m = key ? this.meta.get(key) : undefined;
    if (!key || !m) return false;
    const out = this.both(key, (c) => c.shelve(key, minutes, this.now(), actor.actorId, note));
    if (!out.ok) return false;
    m.actorName = actor.by;
    this.shelfInfo.set(key, { by: actor.by, actorId: actor.actorId, note });
    this.handle(out);
    return { stored: await this.drainedWithin(this.storeWaitMs) };
  }

  /** How long a shelve waits for the queue to store it; test hook. */
  storeWaitMs = 15_000;
  /** How long a shelve or unshelve waits (pending create, then queue) before it compares revisions; test hook. */
  precheckWaitMs = 2_000;

  /** True when the queue drained within `ms` (0 = only if it is already empty). */
  async drainedWithin(ms: number): Promise<boolean> {
    if (ms <= 0) return this.queue.length === 0 && !this.draining;
    const started = Date.now();
    await this.flush(ms);
    return Date.now() - started < ms;
  }

  /** Clears the shelf of a live alarm for an operator. False when it was not shelved (nothing changes). */
  async applyUnshelve(
    alarmId: string,
    actor: { by: string; actorId: string | null },
  ): Promise<false | { stored: boolean }> {
    const key = this.idToKey.get(alarmId);
    const m = key ? this.meta.get(key) : undefined;
    if (!key || !m) return false;
    const out = this.both(key, (c) => c.unshelve(key, this.now(), actor.actorId));
    if (!out.ok) return false;
    m.actorName = actor.by;
    this.handle(out);
    return { stored: await this.drainedWithin(this.storeWaitMs) };
  }

  // ------------------------------------------------------------------------------------------ output

  /** Applies engine output: stores the commands (unless `persisted`) and publishes the frames. */
  private handle(out: EngineOutput, persisted = false): void {
    for (const c of out.commands) {
      try {
        if (c.kind === 'upsert') this.onUpsert(c, persisted);
        else this.onIncident(c, persisted);
      } catch (e) {
        this.log.warn(`engine command failed: ${(e as Error).message}`);
      }
    }
    const framed = new Set<string>();
    const groups = new Set<string>();
    for (const f of out.frames) {
      if (f.type === 'alarm_counts') {
        this.live.publish('alarm_counts', { type: 'alarm_counts', counts: f.counts });
        continue;
      }
      const s = f.alarm;
      if (f.transition === 'unshelve' && s.state === 'normal') continue; // nothing to unshelve on a cleared, acked alarm
      const m = this.meta.get(s.key);
      if (!m) continue;
      framed.add(s.key);
      groups.add(`${s.ruleId}|${s.deviceId}`);
      const fresh = this.engine.snapshot(s.key);
      this.publishAlarm(s, m, f.transition, fresh ? fresh.highlighted : s.highlighted);
    }
    // a sibling level may have lost or gained the highlight without a frame of its own
    for (const g of groups) {
      for (const key of this.groups.get(g) ?? []) {
        if (framed.has(key)) continue;
        const fresh = this.engine.snapshot(key);
        const m = this.meta.get(key);
        if (!fresh || !m || this.published.get(key) === fresh.highlighted) continue;
        this.publishAlarm(fresh, m, 'update', fresh.highlighted);
      }
    }
  }

  private publishAlarm(
    s: InstanceSnapshot,
    m: Meta,
    transition: AlarmFrame['transition'],
    highlighted: boolean,
  ): void {
    const plain = snapshotToDto(s, m, this.names(s.siteId), highlighted);
    const dto = this.withStored(plain, m);
    this.published.set(s.key, highlighted);
    const frame: AlarmFrame = { type: 'alarm', transition, alarm: dto };
    this.live.publish('alarm', frame);
    // folded into a line alarm, or the meter answers again: the held message is not sent
    if (this.held.has(s.key) && (s.suppressed || !isActiveState(s.state))) {
      this.held.delete(s.key);
      this.saveHeld();
    }
    if (
      transition === 'pickup' &&
      !this.replaying &&
      !NEVER_SENT.has(s.ruleId) &&
      PRIORITY_ORDER[s.priority] >= PRIORITY_ORDER[NOTIFY_MIN_PRIORITY]
    ) {
      if (s.ruleType === 'comm_loss') {
        this.held.set(s.key, { id: m.id, due: this.now() + COMM_NOTIFY_HOLD_MS });
        this.saveHeld();
      } else this.notify(() => this.notifier?.onPickup(dto));
    }
  }

  private withStored(plain: AlarmV2Dto, m: Meta): AlarmV2Dto {
    if (!m.catchUpMark && !m.extra) return plain;
    return { ...plain, detail: { ...plain.detail, ...m.extra, ...m.catchUpMark } };
  }

  /** Sends the held meter-offline messages whose time is up and whose alarm still stands. */
  private sendHeld(now: number): void {
    // without the stream nobody knows whether the meter is back
    if (this.live.status() !== 'up' || now < this.liveSince + HELD_LIVE_GRACE_MS) return;
    let changed = false;
    for (const [key, h] of [...this.held]) {
      if (now < h.due) continue;
      this.held.delete(key);
      changed = true;
      const s = this.engine.snapshot(key);
      const m = this.meta.get(key);
      if (!s || !m || m.id !== h.id || s.suppressed || !isActiveState(s.state)) continue;
      const dto = this.withStored(snapshotToDto(s, m, this.names(s.siteId), s.highlighted), m);
      this.notify(() => this.notifier?.onPickup(dto));
    }
    for (const [id, h] of [...this.heldIncidents]) {
      const due = [...h.meters].filter(([, at]) => now >= at).map(([key]) => key);
      if (due.length === 0) continue;
      changed = true;
      const out = due.some((key) => {
        const s = this.engine.snapshot(key);
        return s !== undefined && !s.suppressed && isActiveState(s.state);
      });
      if (out) {
        this.heldIncidents.delete(id);
        this.notify(() => this.notifier?.onIncidentOpen(h.dto));
        continue;
      }
      for (const key of due) h.meters.delete(key);
      if (h.meters.size === 0 && h.closed) this.heldIncidents.delete(id);
    }
    if (changed) this.saveHeld();
  }

  /** The held messages survive a restart. Writes keep their order; `putAll` logs its own failures. */
  private saveHeld(): void {
    const items = [...this.held.values()].map((h) => ({ id: h.id, due: h.due }));
    const incidents = [...this.heldIncidents.values()].map((h) => ({
      dto: h.dto,
      meters: [...h.meters].flatMap(([key, due]) => {
        const id = this.meta.get(key)?.id;
        return id === undefined ? [] : [{ id, due }];
      }),
    }));
    const value = incidents.length > 0 ? { items, incidents } : { items };
    this.heldSave = this.heldSave.then(() => this.putAll(HELD_KEY, value));
  }

  private async loadHeld(): Promise<void> {
    for (const siteId of this.dirs.keys()) {
      const v = (await this.settings.get(siteId, HELD_KEY))?.value as
        { items?: unknown; incidents?: unknown } | undefined;
      if (Array.isArray(v?.incidents))
        for (const x of v.incidents as { dto?: IncidentDto; meters?: unknown }[]) {
          if (typeof x?.dto?.id !== 'string' || !Array.isArray(x.meters)) continue;
          const meters = new Map<string, number>();
          for (const m of x.meters as { id?: unknown; due?: unknown }[]) {
            const key = typeof m?.id === 'string' ? this.idToKey.get(m.id) : undefined;
            if (key && typeof m.due === 'number') meters.set(key, m.due);
          }
          // the start-up closes the open incidents: no meter joins this one any more
          if (meters.size > 0)
            this.heldIncidents.set(x.dto.id, { dto: x.dto, meters, closed: true });
        }
      if (!Array.isArray(v?.items)) continue;
      for (const x of v.items as { id?: unknown; due?: unknown }[]) {
        if (typeof x?.id !== 'string' || typeof x.due !== 'number') continue;
        const key = this.idToKey.get(x.id);
        if (key) this.held.set(key, { id: x.id, due: x.due });
      }
    }
  }

  private notify(fn: () => void | Promise<void> | undefined): void {
    try {
      void Promise.resolve(fn()).catch((e: unknown) =>
        this.log.warn(`alarm notifier failed: ${(e as Error).message}`),
      );
    } catch (e) {
      this.log.warn(`alarm notifier failed: ${(e as Error).message}`);
    }
  }

  private pickupInput(s: InstanceSnapshot, m: Meta, atMs: number): AlarmPickupInput {
    const detail: Record<string, unknown> = { ruleName: s.ruleName, ruleType: s.ruleType };
    if (s.extremePhase) detail['phase'] = s.extremePhase;
    if (m.nominal !== undefined) detail['nominal'] = m.nominal;
    if (!this.dirs.get(s.siteId)?.devices.has(s.deviceId) && s.deviceId !== '')
      detail['source'] = s.deviceId;
    if (m.extra) Object.assign(detail, m.extra);
    if (m.catchUpMark) Object.assign(detail, m.catchUpMark);
    return {
      id: m.id,
      siteId: s.siteId,
      ruleId: m.dbRuleId,
      ruleRevision: m.ruleRevision,
      kind: m.kind as AlarmDbKind,
      level: dbLevel(s.ruleType, s.level),
      category: s.category,
      deviceId: s.deviceId,
      tagKey: s.tagKey,
      priority: s.priority,
      direction: dbDirection(s.direction),
      unit: m.unit,
      setpoint: s.setpoint,
      value: s.lastValue,
      at: new Date(atMs),
      detail,
      extremeValue: s.extremeValue,
      extremePhase: dbPhase(s.extremePhase),
    };
  }

  /** The facts of a data-gap record: each meter with its own gap, and its line alarm. */
  private gapFacts(s: InstanceSnapshot, m: Meta): Record<string, unknown> | undefined {
    if (s.ruleId !== SYSTEM_RULE_IDS.lineGap) return undefined;
    const names = this.names(s.siteId);
    const meters = (s.extra?.['meters'] ?? []) as { deviceId: string; minutes: number | null }[];
    const linked =
      m.extra?.['linkedAlarmId'] ??
      this.meta.get(`${SYSTEM_RULE_IDS.lineDown}|${s.deviceId}|on`)?.id;
    return {
      ruleName: s.ruleName,
      notCounted: true,
      meters: meters.map((x) => ({ ...x, name: names.deviceName(x.deviceId) ?? x.deviceId })),
      ...(typeof linked === 'string' ? { linkedAlarmId: linked } : {}),
    };
  }

  /** The other direction of the link: the line alarm points at its data-gap record. */
  private linkLineAlarm(gap: InstanceSnapshot, m: Meta): void {
    const key = `${SYSTEM_RULE_IDS.lineDown}|${gap.deviceId}|on`;
    const line = this.meta.get(key);
    const s = this.engine.snapshot(key);
    if (!line || !s) return;
    line.extra = { ...line.extra, linkedAlarmId: m.id };
    this.storeDetail(key, line, line.extra);
    this.publishAlarm(s, line, 'update', s.highlighted);
  }

  private storeDetail(key: string, m: Meta, patch: Record<string, unknown>): void {
    const id = m.id;
    this.enqueueState(id, 'detail', `detail ${key}`, async () => {
      await this.instances.setDetail(this.rowOf(id), patch);
    });
  }

  private onUpsert(c: Extract<EngineCommand, { kind: 'upsert' }>, persisted: boolean): void {
    const s = c.instance;
    const t = c.transition;
    let m = this.meta.get(s.key);
    if (!m || s.episode > m.episode) m = this.newMeta(s);
    if (persisted) {
      m.persisted.priority = s.priority;
      return;
    }
    if (t?.kind === 'unshelve' && s.state === 'normal') return;
    const id = m.id;
    const key = s.key;
    const gapFacts = this.gapFacts(s, m);
    if (gapFacts && JSON.stringify(gapFacts) !== JSON.stringify(m.extra)) {
      m.extra = gapFacts;
      // a new row carries it from the start (`pickupInput`); a stored one is updated
      if (t?.kind !== 'pickup') this.storeDetail(key, m, gapFacts);
    }
    switch (t?.kind) {
      case 'pickup': {
        if (this.replaying && this.catchUpMark) m.catchUpMark = this.catchUpMark;
        const input = this.pickupInput(s, m, t.at);
        m.persisted = {
          ...m.persisted,
          extreme: s.extremeValue,
          priority: s.priority,
          lastValue: s.lastValue,
          ruleName: s.ruleName,
        };
        const prev = m.supersedes;
        m.supersedes = undefined;
        // A new episode of a shelved alarm stays shelved until the shelf runs out: the new row carries it, so the
        // stored counts agree with the engine's (the engine keeps `shelvedUntil` across episodes).
        const carry =
          s.shelvedUntil !== null
            ? {
                until: new Date(s.shelvedUntil),
                by: this.shelfInfo.get(key)?.by ?? 'system',
                note: this.shelfInfo.get(key)?.note ?? '',
                actorId: this.shelfInfo.get(key)?.actorId ?? null,
                at: new Date(t.at),
              }
            : null;
        this.enqueueState(
          id,
          'pickup',
          `pickup ${key}`,
          async () => {
            const res = await this.instances.pickup(input);
            // stored as a row of its own because the id was a stored row's: the writes of this alarm follow it up
            // to its end, the key's meta stays with the stored row
            if (res.alarm.id !== id && res.kind === 'opened') this.takenAs.set(id, res.alarm.id);
            else if (res.alarm.id !== id) this.remapId(key, id, res.alarm.id);
            if (carry) await this.instances.shelve(res.alarm.id, carry);
            if (prev && this.rowOf(prev) !== res.alarm.id && !this.unstored.has(prev)) {
              // the earlier occurrence was cleared and never acknowledged: it must not count next to the new one
              await this.instances.ack(
                this.rowOf(prev),
                {
                  by: 'system',
                  actorId: null,
                  note: 'superseded by a new pick-up',
                  at: new Date(t.at),
                },
                null,
              );
            }
          },
          { creates: id, since: t.at - (this.engineRules.get(s.ruleId)?.delayOnS ?? 0) * 1000 },
        );
        if (gapFacts) this.linkLineAlarm(s, m);
        break;
      }
      case 'dropout': {
        const extreme = s.extremeValue;
        const need = extreme !== null && extreme !== m.persisted.extreme;
        m.persisted.extreme = extreme;
        m.persisted.lastValue = s.lastValue;
        const phase = dbPhase(s.extremePhase);
        const at = new Date(s.extremeAt ?? t.at);
        const last = s.lastValue;
        // the engine drops an alarm without the condition ending when its rule is removed (a retired meter's
        // built-in rules go with it): the feed must not read that as "restored" (X3Q-P2R-06)
        // a warning that became an alarm did not end either
        const clearReason =
          t.note === RULE_REMOVED_NOTE
            ? 'rule_removed'
            : t.note === METER_REPLACED_NOTE
              ? 'meter_replaced'
              : t.note === LEVEL_RAISED_NOTE
                ? 'raised_to_alarm'
                : // owner answers 161, 169: still on when an old recheck ended (shown on screen with F9-c)
                  t.note === END_NOT_KNOWN_NOTE
                  ? 'end_not_known'
                  : undefined;
        // a recheck that did not see the minutes before this end says so on the row (`recordedEnd`)
        const seen = this.replaying ? this.seenByWindow.get(this.recheckFrom) : undefined;
        const unseen = !!seen && !this.seenEnd(seen, s.key, s.ruleId, s.deviceId, t.at);
        this.enqueueState(id, 'dropout', `dropout ${key}`, async () => {
          const rid = this.rowOf(id);
          // before the end itself: a row is never seen as ended without its mark
          if (unseen) await this.instances.setDetail(rid, { endNotSeen: true });
          if (need)
            await this.instances.recordExtreme(
              rid,
              { value: extreme, phase, at },
              { transition: false },
            );
          await this.instances.dropout(
            rid,
            new Date(t.at),
            last,
            ...(clearReason ? [clearReason] : []),
          );
          if (this.takenAs.has(id)) this.takenDone.add(id);
        });
        break;
      }
      case 'ack':
        // an ack the engine reports on its own (REST acks are `persisted`)
        m.ack = { at: t.at, by: t.actorId ?? 'system', note: t.note ?? null };
        this.enqueueState(id, 'ack', `ack ${key}`, async () => {
          await this.instances.ack(
            this.rowOf(id),
            {
              by: t.actorId ?? 'system',
              actorId: t.actorId ?? null,
              note: t.note ?? null,
              at: new Date(t.at),
            },
            null,
          );
        });
        break;
      case 'shelve': {
        const by = m.actorName ?? t.actorId ?? 'system';
        m.actorName = undefined;
        this.enqueueState(id, 'shelve', `shelve ${key}`, async () => {
          await this.instances.shelve(this.rowOf(id), {
            until: new Date(s.shelvedUntil ?? t.at),
            by,
            note: t.note ?? '',
            actorId: t.actorId ?? null,
            at: new Date(t.at),
          });
        });
        break;
      }
      case 'unshelve': {
        this.shelfInfo.delete(key);
        const by = m.actorName ?? null;
        m.actorName = undefined;
        this.enqueueState(id, 'unshelve', `unshelve ${key}`, async () => {
          await this.instances.unshelve(this.rowOf(id), new Date(t.at), {
            by,
            actorId: t.actorId ?? null,
          });
        });
        break;
      }
      case 'extreme': {
        const value = s.extremeValue;
        if (value === null) break;
        m.persisted.extreme = value;
        const phase = dbPhase(s.extremePhase);
        const at = new Date(s.extremeAt ?? t.at);
        // a history row only for a peak that clearly beats the last one queued; the others are a silent update
        const last = m.historyExtreme;
        // Scale of the deadband. A peak exactly at the setpoint AND at 0 gives scale 0: any difference from the last
        // queued peak then counts (kept on purpose: the first such change is a row, nothing to compare with).
        const scale = Math.abs(value - (s.setpoint ?? 0)) || Math.abs(value);
        if (last === undefined || Math.abs(value - last) >= EXTREME_HISTORY_FRACTION * scale) {
          m.historyExtreme = value;
          this.enqueueState(id, 'extreme', `extreme ${key}`, async () => {
            await this.instances.recordExtreme(this.rowOf(id), { value, phase, at });
          });
        } else {
          this.extremesMerged += 1;
          this.enqueueState(id, 'extreme_silent', `extreme ${key}`, async () => {
            await this.instances.recordExtreme(
              this.rowOf(id),
              { value, phase, at },
              { transition: false },
            );
          });
        }
        break;
      }
      case 'suppress':
      case 'unsuppress': {
        const on = t.kind === 'suppress';
        this.enqueueState(id, t.kind, `${t.kind} ${key}`, async () => {
          await this.instances.setSuppressed(this.rowOf(id), on, new Date(t.at));
        });
        break;
      }
      default:
        // no transition: a priority edit or a new extreme between two extreme frames
        if (isActiveState(s.state)) {
          if (
            s.priority !== m.persisted.priority ||
            (m.persisted.ruleName !== undefined && s.ruleName !== m.persisted.ruleName)
          ) {
            const input = this.pickupInput(s, m, s.lastPickupAt ?? this.now());
            m.persisted.priority = s.priority;
            m.persisted.ruleName = s.ruleName;
            this.enqueueState(id, 'refresh', `refresh ${key}`, async () => {
              await this.instances.pickup({ ...input, id: this.rowOf(id) });
            });
          } else if (s.extremeValue !== null && s.extremeValue !== m.persisted.extreme) {
            const value = s.extremeValue;
            const phase = dbPhase(s.extremePhase);
            const at = new Date(s.extremeAt ?? this.now());
            m.persisted.extreme = value;
            this.enqueueState(id, 'extreme_silent', `extreme ${key}`, async () => {
              await this.instances.recordExtreme(
                this.rowOf(id),
                { value, phase, at },
                { transition: false },
              );
            });
          }
        }
    }
    if (s.chattering !== m.persisted.chattering) {
      m.persisted.chattering = s.chattering;
      const on = s.chattering;
      this.enqueueState(id, 'chattering', `chattering ${key}`, () =>
        this.instances.setChattering(this.rowOf(id), on),
      );
    }
  }

  /** The row of the occurrence queued as `id`: never the row of a newer occurrence of the same key. */
  private rowOf(id: string): string {
    return this.takenAs.get(id) ?? this.storedAs.get(id) ?? id;
  }

  private remapId(key: string, from: string, to: string): void {
    // noted before the check: a newer occurrence may hold the key by now, this one's queued writes still follow
    this.storedAs.set(from, to);
    const m = this.meta.get(key);
    if (!m || m.id !== from) return;
    this.idToKey.delete(from);
    m.id = to;
    this.idToKey.set(to, key);
    // the held message follows its row
    const h = this.held.get(key);
    if (h?.id === from) {
      h.id = to;
      this.saveHeld();
    }
  }

  /** A meter-offline incident waits like its meter's message; anything else is announced at once. */
  private announceIncident(
    c: Extract<EngineCommand, { kind: 'incident' }>,
    dto: IncidentDto,
  ): void {
    const key = c.alarmKey;
    const offline = key !== undefined && this.engine.snapshot(key)?.ruleType === 'comm_loss';
    const held = this.heldIncidents.get(dto.id);
    if (c.op === 'open') {
      if (offline) {
        this.heldIncidents.set(dto.id, {
          dto,
          meters: new Map([[key, this.now() + COMM_NOTIFY_HOLD_MS]]),
        });
        this.saveHeld();
      } else this.notify(() => this.notifier?.onIncidentOpen(dto));
    } else if (held && c.op === 'attach') {
      held.dto = dto;
      if (offline) {
        held.meters.set(key, this.now() + COMM_NOTIFY_HOLD_MS);
      } else {
        this.heldIncidents.delete(dto.id);
        this.notify(() => this.notifier?.onIncidentOpen(dto));
      }
      this.saveHeld();
    } else if (held && c.op === 'close') {
      if (held.meters.size === 0) this.heldIncidents.delete(dto.id);
      else held.closed = true;
      this.saveHeld();
    }
  }

  private onIncident(c: Extract<EngineCommand, { kind: 'incident' }>, persisted: boolean): void {
    const inc = c.incident;
    const dto = incidentSnapshotToDto(inc);
    const frame: IncidentFrame = { type: 'incident', incident: dto };
    // an older window is only stored: clients are told nothing about it
    if (!this.replayingOld) this.live.publish('incident', frame);
    if (!this.replaying) this.announceIncident(c, dto);
    if (persisted) return;
    const alarmKey = c.alarmKey;
    // the occurrence that is meant now: a newer one may hold the key by the time the write runs
    const asked = alarmKey ? this.meta.get(alarmKey)?.id : undefined;
    const alarmId = () => (asked ? this.rowOf(asked) : undefined);
    const open = async (): Promise<void> => {
      try {
        await this.incidents.create({
          id: inc.id,
          siteId: inc.siteId,
          signature: inc.signature,
          category: inc.category,
          title: inc.title,
          startedAt: new Date(inc.startedAt),
          maxPriority: inc.maxPriority,
        });
      } catch (e) {
        if (!(e instanceof DuplicateError)) throw e;
      }
    };
    if (c.op === 'open') {
      this.enqueue(`incident open ${inc.id}`, async () => {
        await open();
        const a = alarmId();
        if (a) await this.incidents.attach(inc.id, a, inc.title);
      });
    } else if (c.op === 'attach') {
      this.enqueue(`incident attach ${inc.id}`, async () => {
        const a = alarmId();
        if (!a || (await this.incidents.attach(inc.id, a, inc.title)) !== null) return;
        // nothing to attach to: the write that opened the incident was given up (a missing right), so it is opened
        // now; not for an alarm that has no row itself
        if ((await this.incidents.get(inc.id)) || !(await this.instances.get(a))) return;
        await open();
        await this.incidents.attach(inc.id, a, inc.title);
      });
    } else {
      const recheck = this.replaying;
      const at = new Date(inc.endedAt ?? this.now());
      this.enqueue(`incident close ${inc.id}`, async () => {
        if (recheck) await this.closeRecheckIncident(inc.id, at);
        else await this.incidents.close(inc.id, at);
      });
    }
  }

  // ------------------------------------------------------------------------------------------ write-behind queue

  /** Plain write (incidents). Subject to the same ceiling as the alarm jobs (see `makeRoom`). */
  private enqueue(label: string, run: () => Promise<unknown>): void {
    if (!this.makeRoom()) return;
    this.queue.push({
      label,
      type: 'write',
      waiting: true,
      run: async () => void (await run()),
      attempts: 0,
      since: this.now(),
      replayed: this.catchingUp,
      next: 0,
    });
    this.kick();
  }

  /**
   * State change of one alarm id (one episode). At most one job per alarm id waits in the queue; further changes
   * join it as steps, in order, each keeping its own times (a pick-up its real pick-up time, a drop-out its real
   * end time). Latest-state kinds (refresh, chattering, silent extreme) replace their earlier step, suppress and
   * unsuppress collapse to the latest of the pair, and past `MAX_EXTREME_HISTORY` a new peak replaces the last
   * history step (moved to the end). These add nothing and never meet the ceiling. A drop-out or an ack is never
   * refused, even opening a job past the ceiling: they are bounded by the number of stored alarms and a drop-out
   * is what makes an episode evictable. Every other new job or step is subject to the absolute ceiling
   * (`QUEUE_HARD_CAP`, `QUEUE_STEP_CAP`, see `makeRoom`). A job that already started is not
   * touched, the next change opens a new job behind it. `creates` marks the pick-up: acks wait for it (`settle`).
   */
  private enqueueState(
    id: string,
    kind: StepKind,
    label: string,
    run: () => Promise<unknown>,
    opts: { creates?: string; since?: number } = {},
  ): void {
    const step: Step = { kind, label, run };
    const since = Math.min(this.now(), opts.since ?? Infinity);
    if (this.unstored.has(id)) {
      this.dropWrite(label);
      return;
    }
    const hit = this.alarmJobs.get(id);
    if (hit && hit.waiting && hit.steps) {
      // A step that replaces or overwrites a waiting one adds nothing: only a net new step meets the ceiling.
      const group = TOGGLE_GROUP[kind];
      let net = 1;
      let removeAt = -1;
      if (kind === 'extreme') {
        let seen = 0;
        for (let i = hit.next; i < hit.steps.length; i++) {
          if (hit.steps[i]!.kind === 'extreme') {
            seen += 1;
            removeAt = i;
          }
        }
        // at the limit the last history step goes and the new peak is queued at the end: nothing behind it
        // (a silent update of an older value, say) can store a lower peak afterwards
        if (seen >= this.limits.maxExtreme) {
          net = 0;
          this.extremesMerged += 1;
        } else removeAt = -1;
      } else if (REPLACEABLE.has(kind) || group) {
        for (let i = hit.steps.length - 1; i >= hit.next; i--) {
          const k = hit.steps[i]!.kind;
          if (k === kind || (group !== undefined && TOGGLE_GROUP[k] === group)) {
            removeAt = i;
            net = 0;
            break;
          }
        }
      }
      // drop-out and ack are never refused (bounded by the number of stored alarms)
      if (net > 0 && kind !== 'dropout' && kind !== 'ack') {
        if (!this.makeRoom(true)) return;
        if (this.alarmJobs.get(id) !== hit) return; // the room made was this very job's (a closed episode)
      }
      this.coalesced += 1;
      if (removeAt >= 0) {
        hit.steps.splice(removeAt, 1);
        this.stepsQueued -= 1;
      }
      hit.steps.push(step);
      hit.since = Math.min(hit.since, since);
      this.stepsQueued += 1;
      if (opts.creates && !hit.creates) {
        hit.creates = opts.creates;
        this.registerCreate(opts.creates);
      }
      return;
    }
    if (kind !== 'dropout' && kind !== 'ack' && !this.makeRoom()) {
      // a refused pick-up: the row will never exist, so neither will anything after it
      if (kind === 'pickup') this.unstored.add(id);
      return;
    }
    this.stepsQueued += 1;
    const job: Job = {
      label,
      type: 'write',
      waiting: true,
      attempts: 0,
      since,
      replayed: this.catchingUp,
      alarmId: id,
      steps: [step],
      next: 0,
      ...(opts.creates ? { creates: opts.creates } : {}),
      run: async () => {
        while (job.next < job.steps!.length) {
          const st = job.steps![job.next]!;
          await st.run();
          job.next += 1;
          this.stepsQueued -= 1;
          job.attempts = 0;
          job.stalls = 0;
          job.stuckSince = undefined;
          job.proven = false;
          // acks wait for the row: it exists as soon as the pick-up is stored, not when the whole job ends
          if (st.kind === 'pickup') this.settled(job.creates);
        }
      },
    };
    if (opts.creates) this.registerCreate(opts.creates);
    this.alarmJobs.set(id, job);
    this.queue.push(job);
    this.kick();
  }

  private registerCreate(id: string): void {
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    this.pendingCreates.set(id, { done, resolve });
  }

  private dropWrite(label: string): void {
    this.droppedState += 1;
    if (!this.lostWrites) {
      this.lostWrites = true;
      this.log.error(
        'alarm records are being lost: the alarm write queue is full. No sign of life is written until the lost time ' +
          'is on record. Once the database is back, restart the API service: it replays that time from the stored ' +
          'readings (at most its newest 24 hours). Acknowledgements, shelves and system alarms are not rebuilt.',
      );
      // its record is queued once there is room again (see `finish`)
      this.lossNotRaised = true;
    }
    if (this.droppedState === 1 || this.droppedState % 1000 === 0) {
      this.log.error(
        `alarm write queue over its safety limit: ${this.droppedState} intermediate writes dropped (last: ${label})`,
      );
    }
  }

  /** One refresh per alarm waits in the queue; a newer value replaces the waiting one. */
  private enqueueTouch(key: string, id: string, v: number | null): void {
    const hit = this.touchJobs.get(key);
    if (hit && hit.job.waiting) {
      hit.value.v = v;
      return;
    }
    if (!this.makeRoom()) return;
    const value = { v };
    const entry = { job: undefined as unknown as Job, value };
    entry.job = {
      label: `touch ${key}`,
      type: 'touch',
      waiting: true,
      attempts: 0,
      since: this.now(),
      next: 0,
      run: async () => {
        await this.instances.touch(id, value.v);
        if (this.touchJobs.get(key) === entry) this.touchJobs.delete(key);
      },
    };
    this.touchJobs.set(key, entry);
    this.queue.push(entry.job);
    this.kick();
  }

  private settled(id: string | undefined): void {
    if (!id) return;
    this.pendingCreates.get(id)?.resolve();
    this.pendingCreates.delete(id);
  }

  /** A finished (or given up) job leaves the queue. */
  private finish(job: Job): void {
    this.queue.shift();
    if (job.steps) this.stepsQueued -= job.steps.length - job.next;
    this.settled(job.creates);
    if (job.alarmId && this.alarmJobs.get(job.alarmId) === job) this.alarmJobs.delete(job.alarmId);
    for (const [k, e] of this.touchJobs) if (e.job === job) this.touchJobs.delete(k);
    // every write queued under an id that was asked for has run by now: what comes later carries the row's own id
    if (this.queue.length === 0) {
      this.storedAs.clear();
      for (const id of this.takenDone) this.takenAs.delete(id);
      this.takenDone.clear();
      this.stalled = false;
    }
    if (this.lossNotRaised && !this.stopped && !this.overCeiling()) {
      this.lossNotRaised = false;
      this.raiseWriteFailure();
    }
  }

  /** Intermediate writes dropped at the safety limit (never a pick-up). Counted and logged. */
  droppedWrites(): number {
    return this.droppedState;
  }

  /** State changes merged into a job that was already waiting for the same alarm. */
  coalescedWrites(): number {
    return this.coalesced;
  }

  private overCeiling(): boolean {
    return this.queue.length >= this.limits.hardCap || this.stepsQueued >= this.limits.stepCap;
  }

  /**
   * Room for one more job (or, with `step`, one more step of a waiting job). At the soft cap value refreshes go
   * first. At the absolute ceiling (jobs `QUEUE_HARD_CAP` or steps `QUEUE_STEP_CAP`; pick-ups and incident opens
   * included) the oldest waiting self-contained job (pick-up and drop-out both in it) is evicted; with none to evict
   * the new job or step is dropped. Both are counted as dropped. An evicted episode never reaches the database, so
   * later writes that reference its id (an ack, a re-pick-up of the same row) are dead-lettered as permanent errors;
   * the start-up restore reconciles what is stored.
   */
  private makeRoom(step = false): boolean {
    if (!step && this.queue.length >= QUEUE_CAP && this.touchJobs.size > 0) {
      const i = this.queue.findIndex((j, n) => j.type === 'touch' && !(n === 0 && this.draining));
      if (i >= 0) {
        const [dropped] = this.queue.splice(i, 1);
        for (const [k, e] of this.touchJobs) if (e.job === dropped) this.touchJobs.delete(k);
        this.log.warn('alarm write queue is full, dropped a value refresh');
      }
    }
    while (this.overCeiling()) {
      if (!this.evictClosedEpisode()) {
        this.dropWrite('queue ceiling');
        return false;
      }
    }
    return true;
  }

  /**
   * Removes the oldest waiting job that holds both a pick-up and a drop-out (a whole, closed episode, whatever
   * else it holds); false when there is none. A job with a drop-out only (its pick-up is already stored) is never evicted.
   */
  private evictClosedEpisode(): boolean {
    const i = this.queue.findIndex(
      (j) =>
        j.waiting &&
        j.steps !== undefined &&
        j.steps.some((x) => x.kind === 'pickup') &&
        j.steps.some((x) => x.kind === 'dropout'),
    );
    if (i < 0) return false;
    const [job] = this.queue.splice(i, 1) as [Job];
    this.stepsQueued -= job.steps!.length - job.next;
    if (job.alarmId && this.alarmJobs.get(job.alarmId) === job) this.alarmJobs.delete(job.alarmId);
    this.settled(job.creates);
    if (job.alarmId) this.unstored.add(job.alarmId); // a later ack must not open a job for a row that is gone
    this.dropWrite(`evicted closed episode ${job.label}`);
    return true;
  }

  private kick(): void {
    if (this.draining) return;
    // a microtask later, so the frames of the output that queued the write are published first
    this.draining = Promise.resolve()
      .then(() => this.drain())
      .finally(() => {
        this.draining = undefined;
        if (this.queue.length > 0 && !this.stopped) this.kick();
      });
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const job = this.queue[0]!;
      job.waiting = false;
      try {
        await job.run();
        this.finish(job);
        if (this.ahead?.job === job) {
          this.ahead.stuck.proven = true;
          this.ahead = undefined;
        }
        if (this.writeFailing && this.queue.length === 0) {
          this.writeFailing = false;
          this.handle(this.engine.setWriteFailures(false, this.now()));
        }
      } catch (e) {
        const away = isTransientDbError(e);
        // past the stuck one another record was stored: an error it causes by itself now counts
        const counted = !away || (job.proven === true && isPerRecordError(e));
        const tries = counted ? (job.attempts += 1) : (job.stalls = (job.stalls ?? 0) + 1);
        const permanent = isPermanentDbError(e);
        const label = job.steps ? (job.steps[job.next]?.label ?? job.label) : job.label;
        this.stalled = true;
        // a night without the database is thousands of tries: the first and then every tenth are logged
        if (!away || tries === 1 || tries % 10 === 0)
          this.log.warn(`alarm write "${label}" failed (${tries}): ${(e as Error).message}`);
        if (permanent || job.attempts >= MAX_ATTEMPTS) {
          // dead letter: a write that can never succeed must not hold up everything behind it. A data or
          // constraint error (bad input, violated constraint) cannot succeed on a retry, so it goes at once.
          const detail = (e as { detail?: unknown }).detail;
          const why = (e as Error).message + (typeof detail === 'string' ? ` (${detail})` : '');
          this.log.error(
            permanent
              ? `alarm write "${label}" dead-lettered at once: permanent database error ${dbErrorCode(e)}: ${why}`
              : `alarm write "${label}" dead-lettered after ${job.attempts} attempts: ${why}`,
          );
          this.deadLetters += 1;
          // an error that can be repaired: the time is kept and replayed after the repair (the catch-up keeps its
          // own window; a system alarm is not rebuilt anyway)
          if (!permanent && !job.replayed && !label.includes(SYSTEM_RULE_IDS.writeFailures))
            this.lostWrites = true;
          if (this.ahead?.job === job) this.ahead = undefined;
          if (job.steps && job.next + 1 < job.steps.length) {
            // only the failing step goes; the later steps of the same alarm still run
            if (job.steps[job.next]?.kind === 'pickup') this.settled(job.creates);
            job.next += 1;
            this.stepsQueued -= 1;
            job.attempts = 0;
            job.stalls = 0;
            job.stuckSince = undefined;
            job.proven = false;
          } else this.finish(job);
          // one record of the loss; never for that record's own writes (it would raise itself again and again)
          if (!label.includes(SYSTEM_RULE_IDS.writeFailures)) this.raiseWriteFailure();
          continue;
        }
        if (job.attempts + (job.stalls ?? 0) >= FAILING_AFTER_ATTEMPTS) this.raiseWriteFailure();
        if (this.stopped) {
          // `flush` calls again until its time is up: do not hammer a database that is not there
          await sleep(250);
          return;
        }
        if (this.ahead?.job === job) {
          // it failed too: back behind the stuck one
          // (the stuck one may have left the queue meanwhile: a value refresh goes first when it is full)
          this.queue.shift();
          const i = this.queue.indexOf(this.ahead.stuck);
          this.queue.splice(i + 1, 0, job);
          this.ahead = undefined;
        } else if (away) this.tryAnother(job, e);
        await this.pause(Math.min(this.retryBaseMs * 2 ** (tries - 1), this.retryMaxMs));
      }
    }
  }

  /**
   * A record that for `STUCK_MS` has failed with an error it may be causing itself: the next record that depends on
   * nothing ahead of it (another alarm) is tried first. Only if that one is stored do the stuck one's failures count.
   * With the database or its alarm table held up, the other one fails too and nothing is ever counted.
   */
  private tryAnother(job: Job, e: unknown): void {
    if (!isPerRecordError(e)) {
      job.stuckSince = undefined;
      job.proven = false;
      return;
    }
    job.stuckSince ??= this.now();
    if (job.proven || this.now() - job.stuckSince < STUCK_MS) return;
    const inserts = (j: Job) => j.steps?.[j.next]?.kind === 'pickup';
    // a new row can be stored while the rows that are there are locked: only a write of the same sort proves anything,
    // and never the engine's own record of this very failure
    const proves = (j: Job) =>
      !j.label.includes(SYSTEM_RULE_IDS.writeFailures) &&
      (!job.steps || inserts(j) === inserts(job));
    const before = new Set([recordKey(job)]);
    let pick: number | undefined;
    for (let i = 1; i < this.queue.length; i++) {
      const j = this.queue[i]!;
      const key = recordKey(j);
      // (one that has not failed yet, if there is one: two bad records must not only try each other)
      if (j.alarmId && proves(j) && !before.has(key) && (pick === undefined || !j.stalls)) {
        pick = i;
        if (!j.stalls) break;
      }
      before.add(key);
    }
    if (pick === undefined) return;
    const [other] = this.queue.splice(pick, 1) as [Job];
    this.queue.unshift(other);
    this.ahead = { job: other, stuck: job };
  }

  /** The built-in "Alarm write failures" alarm; `drain` ends it when the queue is empty again. */
  private raiseWriteFailure(): void {
    if (this.writeFailing) return;
    this.writeFailing = true;
    this.handle(this.engine.setWriteFailures(true, this.now(), this.queue.length));
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }

  /** Resolves when everything queued so far is stored (or after `timeoutMs`). */
  async flush(timeoutMs = 5000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while ((this.queue.length > 0 || this.draining) && Date.now() < end) {
      if (this.draining) await Promise.race([this.draining, sleep(25)]);
      else this.kick();
    }
  }

  /** Writes given up after repeated failures since start (the write-failure alarm covers them while they happen). */
  deadLettered(): number {
    return this.deadLetters;
  }

  /** Waits (bounded) until the rows with these ids exist when their pick-up is still queued (ack right after a pick-up). */
  async settle(ids: readonly string[], timeoutMs = 5000): Promise<void> {
    const waits = ids.flatMap((i) => this.pendingCreates.get(i)?.done ?? []);
    if (waits.length === 0) return;
    await Promise.race([Promise.all(waits), sleep(timeoutMs)]);
  }

  /** Write-behind queue figures for System Health (`GET /health`). */
  writeStats(): {
    queued: number;
    coalesced: number;
    extremesMerged: number;
    dropped: number;
    deadLetters: number;
  } {
    return {
      queued: this.queue.length,
      coalesced: this.coalesced,
      extremesMerged: this.extremesMerged,
      dropped: this.droppedState,
      deadLetters: this.deadLetters,
    };
  }

  /** Why a rule is not evaluated (no meter resolved), or null while it is. For the rule DTO (`unresolvedReason`). */
  unresolvedReason(ruleId: string): string | null {
    if (!this.unresolved.has(ruleId)) return null;
    return this.unresolved.get(ruleId) ?? 'no incomer (Total meter) found in the hierarchy';
  }

  /** Writes waiting in the queue (tests, health). */
  queued(): number {
    return this.queue.length;
  }
}
