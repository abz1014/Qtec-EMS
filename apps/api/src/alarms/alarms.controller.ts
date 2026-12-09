import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ALARM_KINDS,
  ALARM_PRIORITIES,
  ALARM_STATES,
  ALARM_TRANSITION_KINDS,
  AckRequestSchema,
  AlarmListQuerySchema,
  BulkAckRequestSchema,
  ShelveRequestSchema,
} from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { formatIssues } from '../common/zod';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { idParam, optionalIfMatch, whoAcks } from './alarm-http';
import { AlarmsService, type ShelveFailure } from './alarms.service';

/**
 * Alarms (v2). `GET /alarms` is the list with the views, `/alarms/active` and `/alarms/history` keep the W5
 * shape for the v1 screens. Reads: data.read. Acknowledge: operator and above. Rules: alarm-rules.controller.ts.
 * Static paths are declared before `:id`.
 */
@Controller('alarms')
export class AlarmsController {
  constructor(
    private readonly alarms: AlarmsService,
    private readonly audit: AuditService,
    private readonly hierarchy: HierarchyService,
  ) {}

  @Get()
  list(@Query() q: Record<string, unknown>) {
    const { siteId, ...rest } = q;
    const r = new QueryReader({ siteId });
    const site = r.id('siteId', false);
    r.done();
    const parsed = AlarmListQuerySchema.strict().safeParse(rest);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    return this.alarms.list(parsed.data, site);
  }

  @Get('active')
  active(@Query() q: Record<string, unknown>) {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    r.done();
    return this.alarms.activeW5(siteId);
  }

  @Get('counts')
  counts(@Query() q: Record<string, unknown>) {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    r.done();
    return this.alarms.counts(siteId);
  }

  @Get('history')
  async history(@Query() q: Record<string, unknown>) {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    const format = r.oneOf('format', ['alarms', 'transitions'] as const, false);
    const state = r.oneOf('state', ALARM_STATES, false);
    const priority = r.oneOf('priority', ALARM_PRIORITIES, false);
    const kind = r.oneOf('kind', ALARM_KINDS, false);
    const deviceId = r.id('deviceId', false);
    const ack = r.oneOf('acknowledged', ['true', 'false'] as const, false);
    const alarmId = r.id('alarmId', false);
    const transition = r.oneOf('transition', ALARM_TRANSITION_KINDS, false);
    const from = r.instant('from', false);
    const to = r.instant('to', false);
    const limit = r.int('limit', { min: 1, max: 200, default: 50 }) ?? 50;
    const cursor = typeof q['cursor'] === 'string' ? q['cursor'] : undefined;
    r.done();
    if (format === 'transitions') {
      return this.alarms.transitions(siteId, {
        ...(alarmId ? { alarmId } : {}),
        ...(transition ? { kinds: [transition] } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        limit,
        ...(cursor ? { cursor } : {}),
      });
    }
    const site = await this.hierarchy.resolveSite(siteId);
    return this.alarms.historyW5(
      {
        siteId: site,
        ...(state ? { state } : {}),
        ...(priority ? { priority } : {}),
        ...(kind ? { kind } : {}),
        ...(deviceId ? { deviceId } : {}),
        ...(ack === undefined ? {} : { acknowledged: ack === 'true' }),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      },
      limit,
      cursor,
    );
  }

  /** Acknowledge several alarms; one independent outcome per id. Audited once (`alarm_ack_bulk`). */
  @Post('ack')
  @Requires('alarms.ack')
  async ackBulk(@Body() body: unknown, @Req() req: AuthedRequest) {
    const parsed = BulkAckRequestSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const note = parsed.data.note ? parsed.data.note : null;
    const { response, acked } = await this.alarms.ackBulk(parsed.data.ids, whoAcks(req), note);
    await this.audit.record(req, {
      action: 'alarm_ack_bulk',
      targetType: 'alarm',
      detail: {
        requested: parsed.data.ids.length,
        acked: response.acked,
        ids: acked.map((a) => a.id).slice(0, 100),
        note,
      },
    });
    return response;
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.alarms.detail(idParam(id));
  }

  /** `If-Match: <revision>` is optional (W5 clients send none); a stale revision answers 409. */
  @Post(':id/ack')
  @Requires('alarms.ack')
  async ack(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: AuthedRequest,
  ) {
    const parsed = AckRequestSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const note = parsed.data.note ? parsed.data.note : null;
    const { result, record } = await this.alarms.ack(
      idParam(id),
      whoAcks(req),
      note,
      optionalIfMatch(ifMatch),
    );
    if (result.outcome === 'not_found') throw new NotFoundException(`alarm "${id}" not found`);
    if (result.outcome === 'conflict') {
      throw new ConflictException({
        message: `alarm was changed by someone else (current revision ${result.currentRevision}); reload and retry`,
        details: { currentRevision: result.currentRevision },
      });
    }
    if (result.outcome === 'ok' && record) {
      await this.audit.record(req, {
        action: 'alarm_ack',
        targetType: 'alarm',
        targetId: record.id,
        detail: {
          kind: record.kind,
          deviceId: record.deviceId,
          priority: record.priority,
          note,
        },
      });
    }
    return result.alarm;
  }

  /** The change is applied and audited; when the queue did not store it in time the caller hears a 503. */
  private requireStored(stored: boolean | undefined): void {
    if (stored === false) {
      throw new ServiceUnavailableException(
        'the alarm change is applied and audited but not stored yet; reload and check before retrying',
      );
    }
  }

  private shelveFailure(o: ShelveFailure): never {
    if (o.kind === 'conflict') {
      throw new ConflictException({
        message: `alarm was changed by someone else (current revision ${o.currentRevision}); reload and retry`,
        details: { currentRevision: o.currentRevision },
      });
    }
    throw new ConflictException(
      'alarm is cleared and acknowledged (or suppressed): nothing to shelve',
    );
  }

  /**
   * Shelve (`alarms.shelve`): the alarm leaves the counts until the time is up or it is unshelved (AD-B3). The body
   * is `{minutes (5 to 1440), note}`; `If-Match: <revision>` is optional, a stale one answers 409.
   */
  @Post(':id/shelve')
  @Requires('alarms.shelve')
  async shelve(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: AuthedRequest,
  ) {
    const alarmId = idParam(id);
    const parsed = ShelveRequestSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const expected = optionalIfMatch(ifMatch);
    const o = await this.alarms.shelve(
      alarmId,
      whoAcks(req),
      parsed.data.minutes,
      parsed.data.note,
      expected,
    );
    if (o.kind === 'conflict' || o.kind === 'not_shelvable') this.shelveFailure(o);
    await this.audit.record(req, {
      action: 'alarm_shelve',
      targetType: 'alarm',
      targetId: o.record.id,
      detail: {
        kind: o.record.kind,
        deviceId: o.record.deviceId,
        priority: o.record.priority,
        minutes: parsed.data.minutes,
        until: o.record.shelvedUntil?.toISOString() ?? null,
        note: parsed.data.note,
        stored: o.stored !== false,
      },
    });
    this.requireStored(o.stored);
    return o.alarm;
  }

  /** Unshelve early. Idempotent: an alarm that is not shelved comes back unchanged and is not audited. */
  @Delete(':id/shelve')
  @Requires('alarms.shelve')
  async unshelve(@Param('id') id: string, @Req() req: AuthedRequest) {
    const o = await this.alarms.unshelve(idParam(id), whoAcks(req));
    if (o.kind === 'ok') {
      await this.audit.record(req, {
        action: 'alarm_unshelve',
        targetType: 'alarm',
        targetId: o.record.id,
        detail: {
          kind: o.record.kind,
          deviceId: o.record.deviceId,
          priority: o.record.priority,
          stored: o.stored !== false,
        },
      });
      this.requireStored(o.stored);
    }
    if (o.kind === 'conflict' || o.kind === 'not_shelvable') this.shelveFailure(o);
    return o.alarm;
  }
}
