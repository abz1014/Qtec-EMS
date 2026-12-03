import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ALARM_KINDS,
  ALARM_PRIORITIES,
  ALARM_STATES,
  AlarmAckSchema,
  AlarmRuleCreateSchema,
  AlarmRuleUpdateSchema,
} from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import { DEV_USER, type AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { formatIssues } from '../common/zod';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { AlarmsService } from './alarms.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Ids are lowercase uuids; anything else cannot exist (404, never a database error). */
const idParam = (id: string): string => {
  if (!UUID.test(id)) throw new NotFoundException(`"${id}" not found`);
  return id;
};

/** Alarms-lite (W5). Reads: data.read. Acknowledge: operator+. Rules: engineer+. */
@Controller('alarms')
export class AlarmsController {
  constructor(
    private readonly alarms: AlarmsService,
    private readonly audit: AuditService,
    private readonly hierarchy: HierarchyService,
  ) {}

  @Get('active')
  active(@Query() q: Record<string, unknown>) {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    r.done();
    return this.alarms.active(siteId);
  }

  @Get('history')
  async history(@Query() q: Record<string, unknown>) {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    const state = r.oneOf('state', ALARM_STATES, false);
    const priority = r.oneOf('priority', ALARM_PRIORITIES, false);
    const kind = r.oneOf('kind', ALARM_KINDS, false);
    const deviceId = r.id('deviceId', false);
    const ack = r.oneOf('acknowledged', ['true', 'false'] as const, false);
    const from = r.instant('from', false);
    const to = r.instant('to', false);
    const limit = r.int('limit', { min: 1, max: 200, default: 50 }) ?? 50;
    const cursor = typeof q['cursor'] === 'string' ? q['cursor'] : undefined;
    r.done();
    const site = await this.hierarchy.resolveSite(siteId);
    return this.alarms.historyPage(
      {
        siteId: site,
        state,
        priority,
        kind,
        deviceId,
        from,
        to,
        acknowledged: ack === undefined ? undefined : ack === 'true',
      },
      limit,
      cursor,
    );
  }

  @Get('rules')
  rules(@Query() q: Record<string, unknown>) {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    r.done();
    return this.alarms.rules(siteId);
  }

  @Post('rules')
  @Requires('alarms.rules.write')
  async createRule(@Body() body: unknown, @Req() req: AuthedRequest) {
    const parsed = AlarmRuleCreateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const rule = await this.alarms.createRule(parsed.data);
    await this.audit.record(req, {
      action: 'alarm_rule_create',
      targetType: 'alarm_rule',
      targetId: rule.id,
      detail: { siteId: rule.siteId, kind: rule.kind, scopeNodeId: rule.scopeNodeId },
    });
    return rule;
  }

  @Put('rules/:id')
  @Requires('alarms.rules.write')
  async updateRule(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const parsed = AlarmRuleUpdateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const rule = await this.alarms.updateRule(idParam(id), parsed.data);
    await this.audit.record(req, {
      action: 'alarm_rule_update',
      targetType: 'alarm_rule',
      targetId: rule.id,
      detail: { kind: rule.kind, ...parsed.data },
    });
    return rule;
  }

  @Delete('rules/:id')
  @Requires('alarms.rules.write')
  async deleteRule(@Param('id') id: string, @Req() req: AuthedRequest) {
    const rule = await this.alarms.deleteRule(idParam(id));
    await this.audit.record(req, {
      action: 'alarm_rule_delete',
      targetType: 'alarm_rule',
      targetId: rule.id,
      detail: { kind: rule.kind, scopeNodeId: rule.scopeNodeId },
    });
    return { ok: true };
  }

  @Post(':id/ack')
  @Requires('alarms.ack')
  async ack(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const parsed = AlarmAckSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const user = req.user ?? DEV_USER;
    const note = parsed.data.note ? parsed.data.note : null;
    const before = await this.alarms.get(idParam(id));
    const alarm = await this.alarms.acknowledge(before.id, user.displayName ?? user.username, note);
    if (!before.acknowledgedAt) {
      await this.audit.record(req, {
        action: 'alarm_ack',
        targetType: 'alarm',
        targetId: alarm.id,
        detail: { kind: alarm.kind, deviceId: alarm.deviceId, priority: alarm.priority, note },
      });
    }
    return alarm;
  }
}
