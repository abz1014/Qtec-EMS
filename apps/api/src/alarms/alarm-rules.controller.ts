import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  ConflictException,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  AlarmRuleCreateSchema,
  AlarmRuleDocSchema,
  AlarmRulePatchSchema,
  AlarmRuleUpdateSchema,
} from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import { DEV_USER, type AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { formatIssues } from '../common/zod';
import { optionalIfMatch, ruleIdParam } from './alarm-http';
import {
  AlarmRulePreviewService,
  PREVIEW_BUSY,
  PREVIEW_RETRY_AFTER_S,
  PreviewBusyError,
} from './alarm-rules.preview';
import { AlarmRulesService } from './alarm-rules.service';

const isDocBody = (b: unknown): boolean =>
  typeof b === 'object' && b !== null && 'type' in (b as Record<string, unknown>);

/**
 * Alarm rules. W5 bodies (`kind`, `params`) keep working for the five built-in W5 kinds; a body with `type` is a
 * rule document (`AlarmRuleDocSchema`). Reads: data.read. Writes: alarms.rules.write (engineer and above), audited.
 * Every write rebuilds the engine's rules before it answers.
 */
@Controller('alarms/rules')
export class AlarmRulesController {
  constructor(
    private readonly rules: AlarmRulesService,
    private readonly audit: AuditService,
    private readonly preview: AlarmRulePreviewService,
  ) {}

  /** Optional `siteId` query: a built-in rule (`sys.*`) belongs to one site; needed once there are several. */
  private siteOf(q: Record<string, unknown>): string | undefined {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    r.done();
    return siteId;
  }

  @Get()
  list(@Query() q: Record<string, unknown>) {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    const include = r.oneOf('include', ['legacy', 'all'] as const, false);
    r.done();
    return include === 'all' ? this.rules.listAll(siteId) : this.rules.listW5(siteId);
  }

  @Post()
  @Requires('alarms.rules.write')
  async create(@Body() body: unknown, @Req() req: AuthedRequest) {
    const actor = { username: (req.user ?? DEV_USER).username };
    if (isDocBody(body)) {
      const parsed = AlarmRuleDocSchema.safeParse(body);
      if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
      const rule = await this.rules.createDoc(parsed.data, actor);
      await this.audit.record(req, {
        action: 'alarm_rule_create',
        targetType: 'alarm_rule',
        targetId: rule.id,
        detail: {
          siteId: rule.siteId,
          type: rule.type,
          name: rule.name,
          scopeNodeId: rule.scopeNodeId,
          ...(parsed.data.type === 'demand_mdi'
            ? { source: parsed.data.source ?? { mode: 'sum' } }
            : {}),
        },
      });
      return rule;
    }
    const parsed = AlarmRuleCreateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const rule = await this.rules.createW5(parsed.data, actor);
    await this.audit.record(req, {
      action: 'alarm_rule_create',
      targetType: 'alarm_rule',
      targetId: rule.id,
      detail: { siteId: rule.siteId, kind: rule.kind, scopeNodeId: rule.scopeNodeId },
    });
    return rule;
  }

  /**
   * Dry run of a rule document over the last 7 days of 1-minute min/max history (optional `to`: end of the window,
   * default now). Read-only, so it is not audited. 422 for a rule type that cannot be previewed.
   */
  @Post('preview')
  @HttpCode(200)
  @Requires('alarms.rules.write')
  async previewRule(
    @Body() body: unknown,
    @Query() q: Record<string, unknown>,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const r = new QueryReader(q);
    const to = r.instant('to', false);
    r.done();
    if (!isDocBody(body)) throw new BadRequestException('a rule document ("type") is required');
    const parsed = AlarmRuleDocSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    // a client that leaves before the answer stops the queries
    const ac = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) ac.abort();
    };
    // the response socket closes when the client leaves (the request is already closed once its body is read)
    reply.raw.once('close', onClose);
    try {
      return await this.preview.preview(parsed.data, to, ac.signal);
    } catch (e) {
      if (e instanceof PreviewBusyError) {
        void reply.header('Retry-After', String(PREVIEW_RETRY_AFTER_S));
        throw new HttpException(PREVIEW_BUSY, HttpStatus.TOO_MANY_REQUESTS);
      }
      throw e;
    } finally {
      reply.raw.off('close', onClose);
    }
  }

  @Get(':id')
  get(@Param('id') id: string, @Query() q: Record<string, unknown>) {
    return this.rules.get(ruleIdParam(id), this.siteOf(q));
  }

  /** W5 body: parameters of a W5 rule. Rule document: replaces the document of a document rule. */
  @Put(':id')
  @Requires('alarms.rules.write')
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: AuthedRequest,
  ) {
    const expected = optionalIfMatch(ifMatch);
    if (isDocBody(body)) {
      const parsed = AlarmRuleDocSchema.safeParse(body);
      if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
      const rule = await this.sayWhose(req, id, () =>
        this.rules.replaceDoc(ruleIdParam(id), parsed.data, expected),
      );
      await this.audit.record(req, {
        action: 'alarm_rule_update',
        targetType: 'alarm_rule',
        targetId: rule.id,
        detail: {
          type: rule.type,
          name: rule.name,
          revision: rule.revision,
          ...(parsed.data.type === 'demand_mdi'
            ? { source: parsed.data.source ?? { mode: 'sum' } }
            : {}),
        },
      });
      return rule;
    }
    const parsed = AlarmRuleUpdateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const { rule, revision } = await this.sayWhose(req, id, () =>
      this.rules.updateW5(ruleIdParam(id), parsed.data, expected),
    );
    await this.audit.record(req, {
      action: 'alarm_rule_update',
      targetType: 'alarm_rule',
      targetId: rule.id,
      detail: { kind: rule.kind, ...parsed.data, revision },
    });
    return rule;
  }

  /** `enabled` and `priority` of any rule, built-in ones included. */
  @Patch(':id')
  @Requires('alarms.rules.write')
  async patch(
    @Param('id') id: string,
    @Body() body: unknown,
    @Query() q: Record<string, unknown>,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: AuthedRequest,
  ) {
    const parsed = AlarmRulePatchSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const actor = { username: (req.user ?? DEV_USER).username };
    const expected = optionalIfMatch(ifMatch);
    const { rule, before } = await this.sayWhose(req, id, () =>
      this.rules.patch(ruleIdParam(id), parsed.data, expected, actor, this.siteOf(q)),
    );
    const onlyEnabled = parsed.data.priority === undefined && parsed.data.source === undefined;
    const action = onlyEnabled
      ? parsed.data.enabled
        ? 'alarm_rule_enable'
        : 'alarm_rule_disable'
      : 'alarm_rule_update';
    await this.audit.record(req, {
      action,
      targetType: 'alarm_rule',
      targetId: rule.id,
      detail: {
        siteId: rule.siteId,
        type: rule.type,
        builtIn: rule.builtIn,
        revision: rule.revision,
        ...(parsed.data.enabled !== undefined
          ? { enabled: { from: before.enabled, to: rule.enabled } }
          : {}),
        ...(parsed.data.priority !== undefined
          ? { priority: { from: before.priority, to: rule.priority } }
          : {}),
        ...(parsed.data.source !== undefined
          ? { source: { from: before.doc?.['source'] ?? { mode: 'sum' }, to: parsed.data.source } }
          : {}),
      },
    });
    return rule;
  }

  @Delete(':id')
  @Requires('alarms.rules.write')
  async remove(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: AuthedRequest,
  ) {
    const expected = optionalIfMatch(ifMatch);
    const rule = await this.sayWhose(req, id, () => this.rules.remove(ruleIdParam(id), expected));
    await this.audit.record(req, {
      action: 'alarm_rule_delete',
      targetType: 'alarm_rule',
      targetId: rule.id,
      detail: { type: rule.type, scopeNodeId: rule.scopeNodeId },
    });
    return { ok: true };
  }

  /**
   * A save the browser sent twice gets a revision conflict although the stored version is the caller's own. The 409
   * then says so (`savedByYou`), from the newest audit row of the rule: every rule write is audited, but that audit
   * write can fail.
   */
  private async sayWhose<T>(req: AuthedRequest, id: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (e) {
      if (!(e instanceof ConflictException) || !req.user) throw e;
      const body = e.getResponse() as { details?: { currentRevision?: number } };
      if (body.details?.currentRevision === undefined) throw e;
      // The name alone is not enough: somebody else's later save may have left no audit row (the write failed, or
      // is still on its way). The row has to be of the very version that is stored.
      const last = await this.audit.lastActor('alarm_rule', id);
      const stored = body.details.currentRevision;
      const version = (last?.detail as { revision?: unknown } | undefined)?.revision;
      if (last?.actorName !== req.user.username || version !== stored) throw e;
      throw new ConflictException({ ...body, details: { ...body.details, savedByYou: true } });
    }
  }
}
