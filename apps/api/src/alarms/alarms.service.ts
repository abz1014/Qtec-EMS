import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  type AlarmAckResult,
  type AlarmCountsDto,
  type AlarmDetailDto,
  type AlarmDto,
  type AlarmHistoryPage,
  type AlarmListQuery,
  type AlarmListResponse,
  type AlarmRuleSummaryDto,
  type AlarmTransitionKind,
  type AlarmTransitionPage,
  type AlarmsActiveResponse,
  type BulkAckResponse,
  type IncidentAlarmsResponse,
  type AlarmV2Dto,
  ALARM_KINDS,
  countAlarms,
} from '@qtech-ems/contracts';
import {
  AlarmInstanceRepository,
  AlarmRuleRepository,
  IncidentRepository,
  type AckActor,
  type AlarmAckOutcome,
  type AlarmDbCategory,
  type AlarmDbKind,
  type AlarmDbPriority,
  type AlarmInstanceRecord,
  type AlarmListFilter,
} from '../app-db/alarm.repositories';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import { placeLinks } from '../history/place-energy';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { AlarmEngineService } from './alarm-engine.service';
import { locationMeter, placeIndex, placeTimes } from './alarm-places';
import {
  incidentToDto,
  recordToDto,
  recordToW5,
  transitionToDto,
  type DtoNames,
} from './alarm-mapper';
import { SYSTEM_RULE_IDS } from './engine/system-rules';
import { systemRuleUuid } from './engine-map';
import { ScopeResolver, type SiteDir } from './scope-resolver';

/** The v1 screens know the five W5 kinds only; v2 kinds never reach the W5 endpoints. */
const isW5Kind = (k: string): boolean => (ALARM_KINDS as readonly string[]).includes(k);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const encodeCursor = (p: { lastPickupKey: string; id: string }): string =>
  Buffer.from(`${p.lastPickupKey}|${p.id}`).toString('base64url');

export function decodeCursor(c: string): { lastPickupAt: Date; lastPickupKey: string; id: string } {
  const [key, id] = Buffer.from(c, 'base64url').toString().split('|');
  const d = new Date(key ?? '');
  if (!key || !id || !UUID.test(id) || Number.isNaN(d.getTime()) || !/^\d{4}-.*Z$/.test(key)) {
    throw new BadRequestException('invalid cursor');
  }
  return { lastPickupAt: d, lastPickupKey: key, id };
}

/** Cursor of the started-order incident alarm list: tagged `s|`, so it is never taken for an alarm-list cursor and vice versa. */
const encodeStartedCursor = (p: { startedKey: string; id: string }): string =>
  Buffer.from(`s|${p.startedKey}|${p.id}`).toString('base64url');

function decodeStartedCursor(c: string): { startedKey: string; id: string } {
  const [tag, key, id] = Buffer.from(c, 'base64url').toString().split('|');
  if (
    tag !== 's' ||
    !key ||
    !id ||
    !UUID.test(id) ||
    Number.isNaN(new Date(key).getTime()) ||
    !/^\d{4}-.*Z$/.test(key)
  ) {
    throw new BadRequestException('invalid cursor');
  }
  return { startedKey: key, id };
}

const encodeTimeCursor = (t: { time: Date; id: string }): string =>
  Buffer.from(`${t.time.toISOString()}|${t.id}`).toString('base64url');

function decodeTimeCursor(c: string): { time: Date; id: string } {
  const [iso, id] = Buffer.from(c, 'base64url').toString().split('|');
  const d = new Date(iso ?? '');
  if (!id || !/^\d{1,19}$/.test(id) || Number.isNaN(d.getTime())) {
    throw new BadRequestException('invalid cursor');
  }
  return { time: d, id };
}

/** Who acknowledges. */
export interface AckWho {
  by: string;
  actorId: string | null;
}

/** Result of a shelve or unshelve: `already` = an unshelve of an alarm that was not shelved. */
export type ShelveFailure =
  { kind: 'conflict'; currentRevision: number } | { kind: 'not_shelvable' };
export type ShelveOutcome =
  | { kind: 'ok' | 'already'; alarm: AlarmV2Dto; record: AlarmInstanceRecord; stored?: boolean }
  | ShelveFailure;

/** W5 history filters (the v1 screens). */
export interface W5HistoryFilter {
  siteId: string;
  state?: 'active' | 'cleared';
  priority?: 'high' | 'medium' | 'low';
  kind?: string;
  deviceId?: string;
  acknowledged?: boolean;
  from?: Date;
  to?: Date;
}

/** Alarm reads (W5 shapes and the v2 list), acknowledge and the detail view. */
@Injectable()
export class AlarmsService {
  constructor(
    private readonly instances: AlarmInstanceRepository,
    private readonly rules: AlarmRuleRepository,
    private readonly incidents: IncidentRepository,
    private readonly hierarchy: HierarchyService,
    private readonly resolver: ScopeResolver,
    private readonly host: AlarmEngineService,
    @Optional() private readonly replacements?: MeterReplacementRepository,
  ) {}

  // ------------------------------------------------------------------------------------------- helpers

  /** Whether a meter of the site is in service on a tree node now. */
  private standing(dir: SiteDir): (deviceId: string) => boolean {
    return (id) => dir.devices.get(id)?.enabled === true && dir.nodeByDevice.has(id);
  }

  /** Maps rows to v2 DTOs with the engine's live facts (occurrences, highlight) where the alarm is live. */
  private async toDtos(
    siteId: string,
    rows: readonly AlarmInstanceRecord[],
  ): Promise<AlarmV2Dto[]> {
    // F-11: what a replaced meter raised is shown under its place
    const links = rows.length ? await placeLinks(this.replacements) : [];
    let namesOf: (r: AlarmInstanceRecord) => DtoNames;
    if (links.length === 0) {
      const names = this.host.names(siteId);
      namesOf = () => names;
    } else {
      // the resolver's tree, not the engine's copy of it, which is loaded later after a save
      const dir = await this.resolver.directory(siteId);
      const places = placeIndex(links);
      const standing = this.standing(dir);
      namesOf = (r) => ({
        deviceName: (id) => dir.devices.get(id)?.name ?? null,
        knownDevice: (id) => dir.devices.has(id),
        nodePath: (id) => {
          const meter = locationMeter(id, r.startedAt, places, standing);
          return meter === null ? null : this.resolver.nodePath(dir, meter);
        },
      });
    }
    const cold = rows.filter((r) => !this.host.liveOf(r.id));
    // stored rows report the per-key count (the engine's number after a restart), like live alarms do
    const perKey = cold.length
      ? await this.instances.occurrenceCounts(siteId, {
          deviceIds: [...new Set(cold.map((r) => r.deviceId))],
        })
      : new Map<string, number>();
    const picks = cold.length
      ? await this.instances.pickupCounts(cold.map((r) => r.id))
      : new Map<string, number>();
    return rows.map((r) => {
      const live = this.host.liveOf(r.id);
      return recordToDto(r, namesOf(r), {
        occurrences:
          live?.occurrences ??
          perKey.get(`${r.ruleId ?? ''}|${r.deviceId}|${r.level}`) ??
          picks.get(r.id) ??
          1,
        highlighted: live?.highlighted ?? false,
      });
    });
  }

  // ----------------------------------------------------------------------------------------------- W5

  /** W5: the active alarms. Info alarms, shelved and suppressed alarms are v2 only (W5 has neither concept; AD-B3 counts them out too). */
  async activeW5(siteId: string | undefined): Promise<AlarmsActiveResponse> {
    const site = await this.hierarchy.resolveSite(siteId);
    const items: AlarmDto[] = (await this.instances.listActive(site))
      .filter(
        (r) =>
          r.priority !== 'info' &&
          isW5Kind(r.kind) &&
          !r.suppressed &&
          !(r.shelvedUntil && r.shelvedUntil.getTime() > Date.now()),
      )
      .map(recordToW5);
    return { siteId: site, items, counts: countAlarms(items) };
  }

  /** W5: history page, newest first. */
  async historyW5(
    f: W5HistoryFilter,
    limit: number,
    cursor: string | undefined,
  ): Promise<AlarmHistoryPage> {
    const filter: AlarmListFilter = {
      view: 'all',
      shelved: 'include',
      limit,
      ...(f.state ? { state: f.state } : {}),
      ...(f.acknowledged !== undefined ? { acknowledged: f.acknowledged } : {}),
      priority: f.priority ? [f.priority] : ['high', 'medium', 'low'],
      kind: f.kind ? [f.kind as AlarmDbKind] : [...ALARM_KINDS],
      ...(f.deviceId ? { deviceIds: [f.deviceId] } : {}),
      ...(f.from ? { from: f.from } : {}),
      ...(f.to ? { to: f.to } : {}),
      ...(cursor ? { after: decodeCursor(cursor) } : {}),
    };
    const page = await this.instances.list(f.siteId, filter);
    return {
      items: page.items.map(recordToW5),
      nextCursor: page.next ? encodeCursor(page.next) : null,
    };
  }

  /** `GET /alarms/history?format=transitions`: transition feed, newest first. */
  async transitions(
    siteId: string | undefined,
    q: {
      alarmId?: string;
      kinds?: AlarmTransitionKind[];
      from?: Date;
      to?: Date;
      limit: number;
      cursor?: string;
    },
  ): Promise<AlarmTransitionPage> {
    const site = await this.hierarchy.resolveSite(siteId);
    const page = await this.instances.history({
      siteId: site,
      ...(q.alarmId ? { alarmId: q.alarmId } : {}),
      ...(q.kinds ? { kinds: q.kinds } : {}),
      ...(q.from ? { from: q.from } : {}),
      ...(q.to ? { to: q.to } : {}),
      ...(q.cursor ? { after: decodeTimeCursor(q.cursor) } : {}),
      limit: q.limit,
    });
    return {
      items: page.items.map(transitionToDto),
      nextCursor: page.next ? encodeTimeCursor(page.next) : null,
    };
  }

  // ------------------------------------------------------------------------------------------------ v2

  async list(q: AlarmListQuery, siteId?: string): Promise<AlarmListResponse> {
    const site = await this.hierarchy.resolveSite(siteId);
    let deviceIds: string[] | undefined = q.deviceId ? [...q.deviceId] : undefined;
    if (q.nodeId) {
      const dir = await this.resolver.directory(site);
      if (!dir.nodeById.has(q.nodeId))
        throw new BadRequestException(`node "${q.nodeId}" not found`);
      const inNode = this.resolver.nodeDevices(dir, q.nodeId, true);
      deviceIds = [...new Set([...(deviceIds ?? []), ...inNode])];
    }
    // F-11: a place brings the alarms of its earlier meters, each for its own time there
    let deviceTimes: AlarmListFilter['deviceTimes'];
    if (deviceIds) {
      const links = await placeLinks(this.replacements);
      if (links.length) {
        const times = placeTimes(
          deviceIds,
          links,
          this.standing(await this.resolver.directory(site)),
        );
        deviceIds = times.filter((t) => !t.from && !t.to).map((t) => t.deviceId);
        deviceTimes = times.filter((t) => t.from || t.to);
      }
    }
    const from = q.from ? new Date(q.from) : undefined;
    const to = q.to ? new Date(q.to) : undefined;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      throw new BadRequestException('from and to must be ISO date-times');
    }
    const page = await this.instances.list(site, {
      view: q.view,
      shelved: q.shelved,
      ...(q.priority?.length ? { priority: q.priority as AlarmDbPriority[] } : {}),
      ...(q.category?.length ? { category: q.category as AlarmDbCategory[] } : {}),
      ...(q.kind?.length ? { kind: q.kind as AlarmDbKind[] } : {}),
      ...(deviceIds ? { deviceIds } : {}),
      ...(deviceTimes ? { deviceTimes } : {}),
      ...(q.q ? { q: q.q } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(q.cursor ? { after: decodeCursor(q.cursor) } : {}),
      limit: q.limit,
    });
    return {
      items: await this.toDtos(site, page.items),
      nextCursor: page.next ? encodeCursor(page.next) : null,
      counts: await this.instances.counts(site),
    };
  }

  /**
   * `GET /incidents/:id/alarms`: the alarms of one incident, newest start first (started order, so a re-armed alarm is never
   * skipped or repeated while paging; the cursor has the alarm list's shape). null = unknown incident.
   */
  async incidentAlarms(
    incidentId: string,
    limit: number,
    cursor: string | undefined,
  ): Promise<IncidentAlarmsResponse | null> {
    const inc = await this.incidents.find(incidentId);
    if (!inc) return null;
    const after = cursor ? decodeStartedCursor(cursor) : undefined;
    const page = await this.instances.list(inc.siteId, {
      view: 'all',
      shelved: 'include',
      incidentId,
      startedOrder: true,
      limit,
      ...(after ? { after: { lastPickupAt: new Date(after.startedKey), ...after } } : {}),
    });
    return {
      items: await this.toDtos(inc.siteId, page.items),
      nextCursor: page.next ? encodeStartedCursor(page.next) : null,
    };
  }

  async counts(siteId?: string): Promise<AlarmCountsDto> {
    const site = await this.hierarchy.resolveSite(siteId);
    return this.instances.counts(site);
  }

  private async ruleSummary(r: AlarmInstanceRecord): Promise<AlarmRuleSummaryDto | null> {
    if (!r.ruleId) return null;
    const key = Object.values<string>(SYSTEM_RULE_IDS).find((k) => systemRuleUuid(k) === r.ruleId);
    if (key) {
      const ov = (await this.rules.listSystemOverrides(r.siteId)).find((o) => o.name === key);
      const name = typeof r.detail['ruleName'] === 'string' ? r.detail['ruleName'] : key;
      return {
        id: key,
        name,
        type: r.kind,
        priority: ov ? ov.priority : r.priority,
        enabled: ov ? ov.enabled : true,
        builtIn: true,
      };
    }
    const rule = await this.rules.get(r.ruleId);
    if (!rule) return null;
    return {
      id: rule.id,
      name: rule.name,
      type: rule.kind,
      priority: rule.priority,
      enabled: rule.enabled,
      builtIn: false,
    };
  }

  async detail(id: string): Promise<AlarmDetailDto> {
    await this.host.settle([id]);
    const r = await this.get(id);
    const [alarm] = await this.toDtos(r.siteId, [r]);
    const history = await this.instances.history({ siteId: r.siteId, alarmId: r.id, limit: 100 });
    const inc = r.incidentId ? await this.incidents.get(r.incidentId) : null;
    return {
      alarm: alarm!,
      transitions: history.items.map(transitionToDto),
      rule: await this.ruleSummary(r),
      incident: inc ? incidentToDto(inc) : null,
    };
  }

  async get(id: string): Promise<AlarmInstanceRecord> {
    if (!UUID.test(id)) throw new NotFoundException(`alarm "${id}" not found`);
    const r = await this.instances.get(id);
    if (!r) throw new NotFoundException(`alarm "${id}" not found`);
    return r;
  }

  // ----------------------------------------------------------------------------------------------- ack

  private actor(who: AckWho, note: string | null): AckActor {
    return { by: who.by, actorId: who.actorId, note, at: new Date() };
  }

  /** After a stored ack the engine learns about it (its state and frames follow). */
  private told(o: AlarmAckOutcome, who: AckWho, note: string | null): void {
    if (o.kind === 'ok')
      this.host.applyAck(o.alarm.id, who, note, o.alarm.acknowledgedAt?.getTime());
  }

  private async result(id: string, o: AlarmAckOutcome): Promise<AlarmAckResult> {
    if (o.kind === 'not_found') return { id, outcome: 'not_found' };
    if (o.kind === 'conflict')
      return { id, outcome: 'conflict', currentRevision: o.currentRevision };
    const [alarm] = await this.toDtos(o.alarm.siteId, [o.alarm]);
    return { id, outcome: o.kind, alarm: alarm! };
  }

  /** Acknowledge one alarm. `expected` = If-Match revision (null = no check). */
  async ack(
    id: string,
    who: AckWho,
    note: string | null,
    expected: number | null,
  ): Promise<{ result: AlarmAckResult; record: AlarmInstanceRecord | null }> {
    await this.host.settle([id]);
    await this.get(id);
    const o = await this.instances.ack(id, this.actor(who, note), expected);
    this.told(o, who, note);
    return {
      result: await this.result(id, o),
      record: o.kind === 'ok' || o.kind === 'already' ? o.alarm : null,
    };
  }

  /** Acknowledge many alarms, one independent outcome per id. Unknown ids are `not_found`. */
  async ackBulk(
    ids: readonly string[],
    who: AckWho,
    note: string | null,
  ): Promise<{ response: BulkAckResponse; acked: AlarmInstanceRecord[] }> {
    const unique = [...new Set(ids)];
    await this.host.settle(unique);
    const valid = unique.filter((i) => UUID.test(i));
    const outcomes = valid.length
      ? await this.instances.ackMany(
          valid.map((id) => ({ id })),
          this.actor(who, note),
        )
      : [];
    const byId = new Map<string, AlarmAckOutcome>(valid.map((id, i) => [id, outcomes[i]!]));
    const results: AlarmAckResult[] = [];
    const acked: AlarmInstanceRecord[] = [];
    for (const id of unique) {
      const o = byId.get(id) ?? ({ kind: 'not_found' } as const);
      this.told(o, who, note);
      if (o.kind === 'ok') acked.push(o.alarm);
      results.push(await this.result(id, o));
    }
    return { response: { acked: acked.length, results }, acked };
  }

  // ------------------------------------------------------------------------------------------------ shelve

  private async shelvedView(
    id: string,
  ): Promise<{ alarm: AlarmV2Dto; record: AlarmInstanceRecord }> {
    const record = await this.get(id);
    const [alarm] = await this.toDtos(record.siteId, [record]);
    return { alarm: alarm!, record };
  }

  /** One shelve or unshelve at a time per alarm: the revision check and the engine change must not interleave. */
  private readonly shelfLocks = new Map<string, Promise<unknown>>();

  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.shelfLocks.get(id) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => undefined);
    this.shelfLocks.set(id, tail);
    void tail.then(() => {
      if (this.shelfLocks.get(id) === tail) this.shelfLocks.delete(id);
    });
    return run;
  }

  /**
   * Waits for the alarm's pending create and the write queue, together at most `precheckWaitMs` (2 s), so a degraded
   * queue never holds a shelve call for long: 503 when it is not stored in time.
   */
  private async precheck(id: string): Promise<void> {
    const budget = this.host.precheckWaitMs;
    const started = Date.now();
    await this.host.settle([id], budget);
    if (!(await this.host.drainedWithin(Math.max(0, budget - (Date.now() - started))))) {
      throw new ServiceUnavailableException('the alarm queue is busy; try again shortly');
    }
  }

  /**
   * Shelve one live alarm for `minutes` (AD-B3: it leaves the counts and every view but `all`). The engine owns the
   * change and its write goes through the engine queue. `expected` = If-Match revision (null = no check).
   */
  async shelve(
    id: string,
    who: AckWho,
    minutes: number,
    note: string,
    expected: number | null,
  ): Promise<ShelveOutcome> {
    return this.serial(id, async () => {
      // the stored revision must include every queued write before it is compared
      await this.precheck(id);
      const before = await this.get(id);
      if (expected !== null && before.revision !== expected) {
        return { kind: 'conflict', currentRevision: before.revision } as const;
      }
      const done = await this.host.applyShelve(id, who, minutes, note);
      if (!done) return { kind: 'not_shelvable' } as const;
      return { kind: 'ok', stored: done.stored, ...(await this.shelvedView(id)) } as const;
    });
  }

  /** Clears the shelf. `already` (nothing to do, nothing audited) when the alarm is not shelved. */
  async unshelve(id: string, who: AckWho): Promise<ShelveOutcome> {
    return this.serial(id, async () => {
      await this.precheck(id);
      await this.get(id);
      const done = await this.host.applyUnshelve(id, who);
      const view = await this.shelvedView(id);
      return done
        ? ({ kind: 'ok', stored: done.stored, ...view } as const)
        : ({ kind: 'already', ...view } as const);
    });
  }
}
