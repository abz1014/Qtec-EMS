import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ALARM_KIND_INFO,
  countAlarms,
  defaultAlarmRules,
  normalizeRuleParams,
  type AlarmDto,
  type AlarmHistoryPage,
  type AlarmRule,
  type AlarmRuleCreate,
  type AlarmRuleUpdate,
  type AlarmRulesResponse,
  type AlarmsActiveResponse,
  SETTING_CONTRACT_MDI_KW,
  settingNumber,
} from '@qtech-ems/contracts';
import {
  AlarmFilter,
  AlarmRecord,
  AlarmRepository,
  DuplicateError,
  HierarchyRepository,
  SettingsRepository,
} from '../app-db/app.repositories';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { HistoryRepository } from '../history/history.repository';
import { LiveRelayService } from '../live/live-relay.service';
import { ActiveAlarm, AlarmEngine, Observation } from './engine';
import { DeviceLive, DeviceRefs, NO_REFS, observeDemand, observeDevice } from './observe';

const SEEDED_KEY = 'alarm_rules_seeded';
const REFS_TTL_MS = 5 * 60_000;
export const DEFAULT_EVAL_MS = 2000;
/** Rule kinds that apply per meter (demand is site-level). */
const PER_DEVICE = ['voltage_ln', 'frequency', 'power_factor', 'comm_loss'] as const;

export function toDto(r: AlarmRecord): AlarmDto {
  return {
    id: r.id,
    siteId: r.siteId,
    ruleId: r.ruleId,
    kind: r.kind,
    deviceId: r.deviceId === '' ? null : r.deviceId,
    priority: r.priority,
    state: r.state,
    startedAt: r.startedAt.toISOString(),
    clearedAt: r.clearedAt ? r.clearedAt.toISOString() : null,
    peakValue: r.peakValue,
    lastValue: r.lastValue,
    threshold: r.threshold,
    unit: r.unit,
    tagKey: r.tagKey,
    direction: r.direction,
    detail: r.detail,
    acknowledgedAt: r.acknowledgedAt ? r.acknowledgedAt.toISOString() : null,
    acknowledgedBy: r.acknowledgedBy,
    ackNote: r.ackNote,
  };
}

export const encodeCursor = (r: AlarmRecord): string =>
  Buffer.from(`${r.startedAt.toISOString()}|${r.id}`).toString('base64url');

export function decodeCursor(c: string): { startedAt: Date; id: string } {
  const [iso, id] = Buffer.from(c, 'base64url').toString().split('|');
  const d = new Date(iso ?? '');
  if (!id || Number.isNaN(d.getTime())) throw new BadRequestException('invalid cursor');
  return { startedAt: d, id };
}

function refsFromTags(
  tags: { key: string; unit: string | null; meta: Record<string, unknown> }[],
): DeviceRefs {
  const metaNum = (keys: string[], field: string): number | null => {
    for (const k of keys) {
      const v = tags.find((t) => t.key === k)?.meta?.[field];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
    }
    return null;
  };
  const unit = tags.find((t) => t.key === 'p_total')?.unit?.toLowerCase();
  return {
    nominalV: metaNum(['v_an', 'v_bn', 'v_cn', 'v_ln_avg'], 'nominal'),
    tolPct: metaNum(['v_an', 'v_ln_avg'], 'tolerance_pct'),
    nominalHz: metaNum(['freq'], 'nominal'),
    tolHz: metaNum(['freq'], 'tolerance'),
    pfMin: metaNum(['pf_total'], 'min'),
    kwFactor: unit === 'w' ? 0.001 : unit === 'mw' ? 1000 : 1,
  };
}

/** Called with the site id after the alarm set (raised, cleared, priority or acknowledgement) changed. */
export type AlarmsChangedListener = (siteId: string) => void;

/**
 * Alarms-lite: limit rules per site, evaluated on the live cache every few seconds (no collector
 * change). State lives in app.alarm so a restart keeps active alarms.
 */
@Injectable()
export class AlarmsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Alarms');
  private readonly engine = new AlarmEngine();
  private readonly refs = new Map<string, { at: number; refs: DeviceRefs }>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private readonly listeners = new Set<AlarmsChangedListener>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly repo: AlarmRepository,
    private readonly settings: SettingsRepository,
    private readonly hierarchyRepo: HierarchyRepository,
    private readonly hierarchy: HierarchyService,
    private readonly history: HistoryRepository,
    private readonly live: LiveRelayService,
  ) {}

  onModuleInit(): void {
    const ms = this.config.alarmEvalMs ?? DEFAULT_EVAL_MS;
    if (ms <= 0) return;
    this.timer = setInterval(() => void this.evaluateOnce(), ms);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /**
   * Explicit change hook for consumers such as alarm outputs (and the future Plan B engine). A
   * listener must not throw or block: errors are swallowed and logged so evaluation never breaks.
   * Returns an unsubscribe function.
   */
  onChange(listener: AlarmsChangedListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(siteId: string): void {
    for (const l of this.listeners) {
      try {
        l(siteId);
      } catch (e) {
        this.log.warn(`alarm change listener failed: ${(e as Error).message}`);
      }
    }
  }

  // ---- rules -------------------------------------------------------------------------------

  /** Stores the default rules the first time a site's rules are read (never again, even if all are deleted). */
  private async ensureSeeded(siteId: string): Promise<void> {
    if (await this.settings.get(siteId, SEEDED_KEY)) return;
    for (const r of defaultAlarmRules()) {
      try {
        await this.repo.createRule({ ...r, siteId });
      } catch (e) {
        if (!(e instanceof DuplicateError)) throw e;
      }
    }
    await this.settings.put(siteId, SEEDED_KEY, { v: 1 });
  }

  async rules(siteId: string | undefined): Promise<AlarmRulesResponse> {
    const site = await this.hierarchy.resolveSite(siteId);
    await this.ensureSeeded(site);
    return { siteId: site, rules: await this.repo.listRules(site) };
  }

  private async checkScope(siteId: string, scope: string | null, kind: string): Promise<void> {
    if (scope === null) return;
    if (kind === 'demand_mdi')
      throw new UnprocessableEntityException('the demand rule applies to the whole site only');
    const { nodes } = await this.hierarchyRepo.getCurrent(siteId);
    if (!nodes.some((n) => n.id === scope))
      throw new UnprocessableEntityException(`hierarchy node "${scope}" not found`);
  }

  async createRule(body: AlarmRuleCreate): Promise<AlarmRule> {
    const site = await this.hierarchy.resolveSite(body.siteId);
    await this.ensureSeeded(site);
    const scope = body.scopeNodeId ?? null;
    await this.checkScope(site, scope, body.kind);
    const p = normalizeRuleParams(body.kind, body.params);
    if (!p.ok) throw new UnprocessableEntityException(p.error);
    try {
      return await this.repo.createRule({
        siteId: site,
        kind: body.kind,
        scopeNodeId: scope,
        enabled: body.enabled ?? true,
        priority: body.priority,
        params: p.params,
        raiseDelayS: body.raiseDelayS ?? 5,
        clearDelayS: body.clearDelayS ?? 10,
      });
    } catch (e) {
      if (e instanceof DuplicateError)
        throw new ConflictException('a rule of this kind already exists for this scope');
      throw e;
    }
  }

  async updateRule(id: string, body: AlarmRuleUpdate): Promise<AlarmRule> {
    const cur = await this.repo.getRule(id);
    if (!cur) throw new NotFoundException(`rule "${id}" not found`);
    let params = body.params;
    if (params !== undefined) {
      const p = normalizeRuleParams(cur.kind, params);
      if (!p.ok) throw new UnprocessableEntityException(p.error);
      params = p.params;
    }
    const upd = await this.repo.updateRule(id, { ...body, params });
    if (!upd) throw new NotFoundException(`rule "${id}" not found`);
    return upd;
  }

  async deleteRule(id: string): Promise<AlarmRule> {
    const cur = await this.repo.getRule(id);
    if (!cur || !(await this.repo.deleteRule(id)))
      throw new NotFoundException(`rule "${id}" not found`);
    return cur;
  }

  // ---- reads / acknowledge -----------------------------------------------------------------

  async active(siteId: string | undefined): Promise<AlarmsActiveResponse> {
    const site = await this.hierarchy.resolveSite(siteId);
    const items = (await this.repo.listActive(site)).map(toDto);
    return { siteId: site, items, counts: countAlarms(items) };
  }

  async historyPage(
    filter: AlarmFilter,
    limit: number,
    cursor: string | undefined,
  ): Promise<AlarmHistoryPage> {
    const rows = await this.repo.page(filter, limit + 1, cursor ? decodeCursor(cursor) : undefined);
    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;
    return {
      items: page.map(toDto),
      nextCursor: more ? encodeCursor(page[page.length - 1]!) : null,
    };
  }

  async acknowledge(id: string, by: string, note: string | null): Promise<AlarmDto> {
    const res = await this.repo.acknowledge(id, by, note, new Date());
    if (res.kind === 'not_found') throw new NotFoundException(`alarm "${id}" not found`);
    this.emitChange(res.record.siteId);
    return toDto(res.record);
  }

  async get(id: string): Promise<AlarmDto> {
    const r = await this.repo.get(id);
    if (!r) throw new NotFoundException(`alarm "${id}" not found`);
    return toDto(r);
  }

  // ---- evaluation --------------------------------------------------------------------------

  private async refsFor(deviceId: string, now: number): Promise<DeviceRefs> {
    const hit = this.refs.get(deviceId);
    if (hit && now - hit.at < REFS_TTL_MS) return hit.refs;
    let refs = NO_REFS;
    try {
      refs = refsFromTags(await this.history.listTags(deviceId));
    } catch (e) {
      this.log.warn(`tag lookup failed for ${deviceId}: ${(e as Error).message}`);
    }
    this.refs.set(deviceId, { at: now, refs });
    return refs;
  }

  /** One evaluation round over every site. Exposed for tests; the timer calls it. */
  async evaluateOnce(now = Date.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      // Without the collector stream nothing is known to be live: hold every state.
      if (this.live.status() !== 'up') return;
      const snap = new Map<string, DeviceLive>(
        this.live.snapshot().devices.map((d) => [d.id, { online: d.online, values: d.values }]),
      );
      for (const siteId of await this.hierarchyRepo.listSiteIds()) {
        try {
          await this.evaluateSite(siteId, snap, now);
        } catch (e) {
          this.log.warn(`evaluation of site ${siteId} failed: ${(e as Error).message}`);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async evaluateSite(
    siteId: string,
    snap: ReadonlyMap<string, DeviceLive>,
    now: number,
  ): Promise<void> {
    await this.ensureSeeded(siteId);
    const rules = await this.repo.listRules(siteId);
    const devices = (await this.hierarchyRepo.listSiteDevices(siteId)).filter((d) => d.enabled);
    const { nodes } = await this.hierarchyRepo.getCurrent(siteId);
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const pathOfDevice = new Map(
      nodes.filter((n) => n.deviceId).map((n) => [n.deviceId as string, n.path]),
    );

    // most specific rule wins (deepest scope node containing the meter); a disabled one switches the kind off
    const governing = (kind: string, deviceId: string): AlarmRule | null => {
      const path = pathOfDevice.get(deviceId);
      let best: AlarmRule | null = null;
      let bestLen = -1;
      for (const r of rules) {
        if (r.kind !== kind) continue;
        if (r.scopeNodeId === null) {
          if (bestLen < 0) best = r;
          continue;
        }
        const node = nodeById.get(r.scopeNodeId);
        if (node && path && path.startsWith(node.path) && node.path.length > bestLen) {
          best = r;
          bestLen = node.path.length;
        }
      }
      return best && best.enabled ? best : null;
    };

    const obs: Observation[] = [];
    for (const d of devices) {
      const refs = await this.refsFor(d.id, now);
      for (const kind of PER_DEVICE) {
        const rule = governing(kind, d.id);
        if (rule) obs.push(observeDevice(siteId, d.id, rule, snap.get(d.id), refs));
      }
    }

    const demandRule = governing('demand_mdi', '');
    if (demandRule) {
      const mdi = settingNumber((await this.settings.get(siteId, SETTING_CONTRACT_MDI_KW))?.value);
      const rootId = nodes.find((n) => n.kind === 'site')?.id;
      const total = nodes.find((n) => n.isTotal && n.deviceId && n.parentId === rootId)?.deviceId;
      const kwOf = async (id: string): Promise<number | null> => {
        const live = snap.get(id);
        if (!live?.online) return null;
        const refs = await this.refsFor(id, now);
        for (const k of ['p_dmd_present', 'p_total']) {
          const r = live.values[k];
          if (r && r.q === 0 && r.v !== null && Number.isFinite(r.v)) return r.v * refs.kwFactor;
        }
        return null;
      };
      if (total) {
        const k = snap.get(total)?.values['p_dmd_present'] ? 'p_dmd_present' : 'p_total';
        obs.push(observeDemand(siteId, total, demandRule, await kwOf(total), mdi, k));
      } else {
        const ids = nodes
          .filter((n) => n.kind === 'meter' && n.deviceId)
          .map((n) => n.deviceId as string);
        const parts = await Promise.all(ids.map(kwOf));
        const kw =
          ids.length > 0 && parts.every((p) => p !== null)
            ? parts.reduce<number>((a, b) => a + (b ?? 0), 0)
            : null;
        obs.push(observeDemand(siteId, '', demandRule, kw, mdi, 'p_total'));
      }
    }

    const activeRows = await this.repo.listActive(siteId);
    const byId = new Map(activeRows.map((a) => [a.id, a]));
    const active = new Map<string, ActiveAlarm>(
      activeRows.map((a) => [
        `${a.kind}|${a.deviceId}`,
        { id: a.id, peakValue: a.peakValue, priority: a.priority, direction: a.direction },
      ]),
    );
    let changed = false;
    for (const act of this.engine.step(now, obs, active)) {
      if (act.type === 'open') {
        changed = true;
        const o = act.obs;
        try {
          await this.repo.open({
            siteId,
            ruleId: o.ruleId,
            kind: o.kind,
            deviceId: o.deviceId,
            priority: o.priority,
            startedAt: new Date(now),
            peakValue: o.value,
            lastValue: o.value,
            threshold: o.threshold,
            unit: ALARM_KIND_INFO[o.kind].unit,
            tagKey: o.tagKey,
            direction: o.direction,
            detail: o.detail,
          });
        } catch (e) {
          if (!(e instanceof DuplicateError)) throw e;
        }
      } else if (act.type === 'touch') {
        const cur = byId.get(act.id);
        if (
          cur &&
          cur.lastValue === act.lastValue &&
          cur.peakValue === act.peakValue &&
          !act.priority
        )
          continue;
        await this.repo.touch(act.id, act);
        if (act.priority) changed = true;
      } else {
        await this.repo.clear(act.id, new Date(now), act.lastValue);
        changed = true;
      }
    }
    if (changed) this.emitChange(siteId);
  }
}
