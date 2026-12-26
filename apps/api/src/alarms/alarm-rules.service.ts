import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  defaultRuleCategory,
  normalizeRuleParams,
  type AlarmPriorityV2,
  type AlarmRule,
  type AlarmRuleCreate,
  type AlarmRuleDoc,
  type AlarmRulePatch,
  type AlarmRuleUpdate,
  type AlarmRuleV2Dto,
  type AlarmRulesResponse,
  type AlarmRulesV2Response,
} from '@qtech-ems/contracts';
import {
  AlarmRuleRepository,
  DuplicateError,
  type AlarmDbKind,
  type AlarmRuleRecord,
} from '../app-db/alarm.repositories';
import { SettingsRepository } from '../app-db/app.repositories';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { AlarmEngineService } from './alarm-engine.service';
import { SYSTEM_RULE_IDS, buildSystemRules } from './engine/system-rules';
import { isSystemRuleId } from './engine-map';
import { LEGACY_CATEGORY, ensureSeeded } from './rule-seed';
import { ScopeResolver, type SiteDir } from './scope-resolver';

const W5_PRIORITY = (p: AlarmPriorityV2): AlarmRule['priority'] => (p === 'info' ? 'low' : p);

/** A W5 rule as the old `/alarms/rules` API shows it. */
export const toW5Rule = (r: AlarmRuleRecord): AlarmRule => ({
  id: r.id,
  siteId: r.siteId,
  kind: r.kind as AlarmRule['kind'],
  scopeNodeId: r.scopeNodeId,
  enabled: r.enabled,
  priority: W5_PRIORITY(r.priority),
  params: r.params,
  raiseDelayS: r.raiseDelayS,
  clearDelayS: r.clearDelayS,
  updatedAt: r.updatedAt.toISOString(),
});

const toV2Rule = (r: AlarmRuleRecord): AlarmRuleV2Dto => ({
  id: r.id,
  siteId: r.siteId,
  name: r.name,
  type: r.kind,
  category: r.category,
  enabled: r.enabled,
  priority: r.priority,
  scopeNodeId: r.scopeNodeId,
  doc: r.doc,
  revision: r.revision,
  builtIn: false,
  legacy: r.legacy,
  updatedAt: r.updatedAt.toISOString(),
});

/** A built-in rule with its override (if any) applied. */
function builtInRules(siteId: string, overrides: readonly AlarmRuleRecord[]): AlarmRuleV2Dto[] {
  const byKey = new Map(overrides.map((o) => [o.name, o]));
  return buildSystemRules({ siteId, allDeviceIds: [] }).map((s) => {
    const o = byKey.get(s.id);
    const enabled = o ? o.enabled : s.enabled;
    const priority = o ? o.priority : s.priority;
    return {
      id: s.id,
      siteId,
      name: s.name,
      type: s.type,
      category: s.category,
      enabled,
      priority,
      scopeNodeId: null,
      doc: {
        schemaVersion: 1,
        builtIn: true,
        id: s.id,
        siteId,
        type: s.type,
        name: s.name,
        enabled,
        category: s.category,
        priority,
        scope: { kind: 'all' },
        delayOnS: s.delayOnS,
        delayOffS: s.delayOffS,
      },
      revision: o ? o.revision : 0,
      builtIn: true,
      legacy: false,
      updatedAt: o ? o.updatedAt.toISOString() : null,
    };
  });
}

const isBuiltInKey = (id: string): boolean => Object.values<string>(SYSTEM_RULE_IDS).includes(id);

export interface RuleActor {
  username: string;
}

/** Rule CRUD (W5 body and the v2 rule document) and the built-in rule overrides. */
@Injectable()
export class AlarmRulesService {
  constructor(
    private readonly rules: AlarmRuleRepository,
    private readonly settings: SettingsRepository,
    private readonly hierarchy: HierarchyService,
    private readonly resolver: ScopeResolver,
    private readonly host: AlarmEngineService,
  ) {}

  private async checkNode(siteId: string, scope: string | null): Promise<void> {
    if (scope === null) return;
    const dir = await this.resolver.directory(siteId);
    if (!dir.nodeById.has(scope)) {
      throw new UnprocessableEntityException(`hierarchy node "${scope}" not found`);
    }
  }

  async checkDocScope(siteId: string, doc: AlarmRuleDoc): Promise<void> {
    const dir = await this.resolver.directory(siteId);
    if (doc.scope.kind === 'node' && !dir.nodeById.has(doc.scope.id)) {
      throw new UnprocessableEntityException(`hierarchy node "${doc.scope.id}" not found`);
    }
    if (doc.scope.kind === 'devices') {
      const bad = doc.scope.ids.find((d) => !dir.devices.has(d));
      if (bad) throw new UnprocessableEntityException(`device "${bad}" not found`);
    }
    if (doc.type === 'demand_mdi' && doc.scope.kind === 'devices') {
      throw new UnprocessableEntityException(
        'the demand rule applies to the whole site or to a node (pin one meter with `source`)',
      );
    }
    this.checkDemandSource(dir, doc);
  }

  /** A pinned meter of a demand rule must exist, belong to the site, not be retired and sit under the rule node (400). */
  private checkDemandSource(dir: SiteDir, doc: AlarmRuleDoc): void {
    if (doc.type !== 'demand_mdi' || doc.source?.mode !== 'meter') return;
    const why = this.resolver.pinProblem(
      dir,
      doc.scope.kind === 'node' ? doc.scope.id : null,
      doc.source.deviceId,
    );
    if (why) throw new BadRequestException(why);
  }

  /** The rule DTO with `unresolvedReason` while the engine cannot evaluate the rule (no meter resolved). */
  private v2(rec: AlarmRuleRecord): AlarmRuleV2Dto {
    const dto = toV2Rule(rec);
    const reason = this.host.unresolvedReason(dto.id);
    return reason === null ? dto : { ...dto, unresolvedReason: reason };
  }

  // ---------------------------------------------------------------------------------------------- reads

  /** W5 shape: the legacy rules only (the v1 screens cannot show document rules). */
  async listW5(siteId: string | undefined): Promise<AlarmRulesResponse> {
    const site = await this.hierarchy.resolveSite(siteId);
    await ensureSeeded(site, this.rules, this.settings);
    const all = await this.rules.list(site);
    return {
      siteId: site,
      rules: all.filter((r) => r.legacy && !r.isSystemOverride).map(toW5Rule),
    };
  }

  /** v2 shape: every user rule plus the built-in rules with their overrides. */
  async listAll(siteId: string | undefined): Promise<AlarmRulesV2Response> {
    const site = await this.hierarchy.resolveSite(siteId);
    await ensureSeeded(site, this.rules, this.settings);
    const all = await this.rules.list(site);
    return {
      siteId: site,
      rules: [
        ...all.filter((r) => !r.isSystemOverride).map((r) => this.v2(r)),
        ...builtInRules(
          site,
          all.filter((r) => r.isSystemOverride),
        ),
      ],
    };
  }

  /** `siteId` only matters for a built-in rule, which exists once per site (optional while there is one site). */
  async get(id: string, siteId?: string): Promise<AlarmRuleV2Dto> {
    if (isSystemRuleId(id)) {
      const site = await this.hierarchy.resolveSite(siteId);
      const found = builtInRules(site, await this.rules.listSystemOverrides(site)).find(
        (r) => r.id === id,
      );
      if (!found) throw new NotFoundException(`rule "${id}" not found`);
      return found;
    }
    const r = await this.rules.get(id);
    if (!r || r.isSystemOverride) throw new NotFoundException(`rule "${id}" not found`);
    return this.v2(r);
  }

  // --------------------------------------------------------------------------------------------- writes

  async createW5(body: AlarmRuleCreate, actor: RuleActor): Promise<AlarmRule> {
    // B2.6w: the demand rule is a rule document now (`type: "demand_mdi"`); a W5 body for it is refused.
    if (body.kind === 'demand_mdi') {
      throw new BadRequestException(
        'the demand rule is a rule document: send {"type":"demand_mdi", ...} instead of the W5 body',
      );
    }
    const site = await this.hierarchy.resolveSite(body.siteId);
    await ensureSeeded(site, this.rules, this.settings);
    const scope = body.scopeNodeId ?? null;
    await this.checkNode(site, scope);
    const p = normalizeRuleParams(body.kind, body.params);
    if (!p.ok) throw new UnprocessableEntityException(p.error);
    try {
      const rec = await this.rules.create({
        siteId: site,
        name: '',
        kind: body.kind as AlarmDbKind,
        category: LEGACY_CATEGORY[body.kind],
        enabled: body.enabled ?? true,
        priority: body.priority,
        scopeNodeId: scope,
        params: p.params,
        raiseDelayS: body.raiseDelayS ?? 5,
        clearDelayS: body.clearDelayS ?? 10,
        doc: null,
        createdBy: actor.username,
        at: new Date(),
      });
      await this.host.requestRebuild();
      return toW5Rule(rec);
    } catch (e) {
      if (e instanceof DuplicateError) {
        throw new ConflictException('a rule of this kind already exists for this scope');
      }
      throw e;
    }
  }

  async createDoc(doc: AlarmRuleDoc, actor: RuleActor): Promise<AlarmRuleV2Dto> {
    const site = await this.hierarchy.resolveSite(doc.siteId);
    await ensureSeeded(site, this.rules, this.settings);
    await this.checkDocScope(site, doc);
    const id = randomUUID();
    const stored = { ...doc, id, siteId: site };
    const rec = await this.rules.create({
      id,
      siteId: site,
      name: doc.name,
      kind: doc.type as AlarmDbKind,
      category: doc.category ?? defaultRuleCategory(doc.type),
      enabled: doc.enabled,
      priority: doc.priority,
      scopeNodeId: doc.scope.kind === 'node' ? doc.scope.id : null,
      params: {},
      raiseDelayS: doc.delayOnS,
      clearDelayS: doc.delayOffS,
      doc: stored as Record<string, unknown>,
      createdBy: actor.username,
      at: new Date(),
    });
    await this.host.requestRebuild();
    return this.v2(rec);
  }

  private async existing(id: string): Promise<AlarmRuleRecord> {
    const cur = await this.rules.get(id);
    if (!cur || cur.isSystemOverride) throw new NotFoundException(`rule "${id}" not found`);
    return cur;
  }

  /** `PUT` with the W5 body: only the legacy rules; document rules are replaced with a document body. */
  /** `revision` is for the audit row: the W5 answer does not carry it. */
  async updateW5(
    id: string,
    body: AlarmRuleUpdate,
    expected: number | null,
  ): Promise<{ rule: AlarmRule; revision: number }> {
    const cur = await this.existing(id);
    if (!cur.legacy) {
      throw new UnprocessableEntityException(
        'this rule has a document: send the full rule document, or PATCH enabled and priority',
      );
    }
    let params = body.params;
    if (params !== undefined) {
      const p = normalizeRuleParams(cur.kind as AlarmRule['kind'], params);
      if (!p.ok) throw new UnprocessableEntityException(p.error);
      params = p.params;
    }
    const res = await this.rules.update(
      id,
      {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        ...(params !== undefined ? { params } : {}),
        ...(body.raiseDelayS !== undefined ? { raiseDelayS: body.raiseDelayS } : {}),
        ...(body.clearDelayS !== undefined ? { clearDelayS: body.clearDelayS } : {}),
      },
      expected,
      new Date(),
    );
    const rec = this.written(res, id);
    await this.host.requestRebuild();
    return { rule: toW5Rule(rec), revision: rec.revision };
  }

  /** `PUT` with a rule document: replaces the document of a document rule. */
  async replaceDoc(
    id: string,
    doc: AlarmRuleDoc,
    expected: number | null,
  ): Promise<AlarmRuleV2Dto> {
    const cur = await this.existing(id);
    if (cur.legacy) {
      throw new UnprocessableEntityException('a built-in W5 rule is edited with its parameters');
    }
    if (doc.type !== cur.kind) {
      throw new UnprocessableEntityException('the rule type cannot change');
    }
    await this.checkDocScope(cur.siteId, doc);
    const res = await this.rules.update(
      id,
      {
        name: doc.name,
        category: doc.category ?? defaultRuleCategory(doc.type),
        enabled: doc.enabled,
        priority: doc.priority,
        scopeNodeId: doc.scope.kind === 'node' ? doc.scope.id : null,
        raiseDelayS: doc.delayOnS,
        clearDelayS: doc.delayOffS,
        doc: { ...doc, id, siteId: cur.siteId } as Record<string, unknown>,
      },
      expected,
      new Date(),
    );
    const rec = this.written(res, id);
    await this.host.requestRebuild();
    return this.v2(rec);
  }

  /** `PATCH`: enabled and priority of a user rule or a built-in rule. */
  async patch(
    id: string,
    body: AlarmRulePatch,
    expected: number | null,
    actor: RuleActor,
    siteId?: string,
  ): Promise<{ rule: AlarmRuleV2Dto; before: AlarmRuleV2Dto }> {
    const before = await this.get(id, siteId);
    if (!before.builtIn && siteId !== undefined && siteId !== before.siteId) {
      throw new BadRequestException(
        `rule "${id}" belongs to site "${before.siteId}", not "${siteId}"`,
      );
    }
    if (before.builtIn) {
      if (!isBuiltInKey(id)) throw new NotFoundException(`rule "${id}" not found`);
      if (body.source !== undefined) {
        throw new BadRequestException('source applies to demand_mdi rule documents only');
      }
      // The engine evaluates the built-in rules for one site only (the first by id) until multi-site built-ins
      // exist. An override for another site would be stored and never applied: refuse it instead of lying.
      const primary = [...(await this.resolver.siteIds())].sort()[0];
      if (before.siteId !== primary) {
        throw new UnprocessableEntityException(
          `built-in rules are only evaluated for site "${primary}" for now; changing them for site "${before.siteId}" would have no effect`,
        );
      }
      if (expected !== null && expected !== before.revision) {
        throw new ConflictException({
          message: `rule was changed by someone else (current revision ${before.revision})`,
          details: { currentRevision: before.revision },
        });
      }
      await this.rules.setSystemOverride(before.siteId, id, {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        by: actor.username,
        at: new Date(),
      });
      await this.host.requestRebuild();
      return { rule: await this.get(id, siteId), before };
    }
    const cur = await this.existing(id);
    if (body.source !== undefined) {
      if (cur.legacy || cur.kind !== 'demand_mdi') {
        throw new BadRequestException('source applies to demand_mdi rule documents only');
      }
      this.checkDemandSource(await this.resolver.directory(cur.siteId), {
        ...(cur.doc as unknown as Extract<AlarmRuleDoc, { type: 'demand_mdi' }>),
        source: body.source,
      });
    }
    const doc = cur.legacy
      ? undefined
      : {
          ...cur.doc,
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          ...(body.source !== undefined ? { source: body.source } : {}),
        };
    const res = await this.rules.update(
      id,
      {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        ...(doc ? { doc } : {}),
      },
      expected,
      new Date(),
    );
    const rec = this.written(res, id);
    await this.host.requestRebuild();
    return { rule: this.v2(rec), before };
  }

  async remove(id: string, expected: number | null): Promise<AlarmRuleV2Dto> {
    if (isSystemRuleId(id)) {
      throw new UnprocessableEntityException('built-in rules cannot be deleted; disable them');
    }
    const cur = await this.existing(id);
    const res = await this.rules.softDelete(id, expected, new Date());
    this.written(res, id);
    await this.host.requestRebuild();
    return this.v2(cur);
  }

  private written(
    res: Awaited<ReturnType<AlarmRuleRepository['update']>>,
    id: string,
  ): AlarmRuleRecord {
    if (res.kind === 'not_found') throw new NotFoundException(`rule "${id}" not found`);
    if (res.kind === 'conflict') {
      throw new ConflictException({
        message: `rule was changed by someone else (current revision ${res.currentRevision}); reload and retry`,
        details: { currentRevision: res.currentRevision },
      });
    }
    return res.record;
  }
}
