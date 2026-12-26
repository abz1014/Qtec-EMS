import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  EnergyReviewRequest,
  EnergyReviewRequestSchema,
  EnergyReviewResult,
  HELD_ENERGY_PAGE_SIZE,
  HELD_ENERGY_PAGE_SIZE_MAX,
  HeldEnergyDetail,
  HeldEnergyPage,
  HeldReportNotes,
} from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { EnergyGuardService } from './energy-guard.service';

function readFilter(query: Record<string, unknown>) {
  const q = new QueryReader(query);
  const filter = {
    siteId: q.id('siteId', false),
    deviceId: q.id('deviceId', false),
    // several meters: the note on a chart must count these, not the whole site
    deviceIds: q.idList('deviceIds', 1000, false),
    from: q.instant('from', false),
    to: q.instant('to', false),
  };
  const status = q.oneOf('status', ['open', 'reviewed'] as const, false) ?? 'open';
  const page = q.int('page', { min: 1, max: 100_000, default: 1 })!;
  const pageSize = q.int('pageSize', {
    min: 1,
    max: HELD_ENERGY_PAGE_SIZE_MAX,
    default: HELD_ENERGY_PAGE_SIZE,
  })!;
  if (filter.from && filter.to && filter.from >= filter.to) q.fail('from must be earlier than to');
  q.done();
  return { filter, status, page, pageSize };
}

const PLAIN: Record<string, string> = {
  decision: 'Choose accept or reject.',
  wrongReading:
    'For reject, say which reading was wrong: previous or current. Do not send it with accept.',
  note: 'Write a note of 1 to 500 characters.',
  previousValue: 'Send the two counter values you were shown, as numbers.',
  currentValue: 'Send the two counter values you were shown, as numbers.',
  other: 'Send only decision, wrongReading, note, previousValue and currentValue.',
};

/** The request, or a 400 in plain English. */
function readRequest(body: unknown): EnergyReviewRequest {
  if ((body as { decision?: unknown } | null)?.decision === 'meter_replaced') {
    throw new BadRequestException(
      'Meter replacement cannot be recorded here yet. Nothing was saved; the reading stays held.',
    );
  }
  const parsed = EnergyReviewRequestSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  const sentences = parsed.error.issues.map((i) => PLAIN[String(i.path[0])] ?? PLAIN.other);
  throw new BadRequestException([...new Set(sentences)].join(' '));
}

/** Review of held energy readings. Read: data.read; decide: energy.review (engineer and admin). */
@Controller('energy-guard')
export class EnergyGuardController {
  constructor(
    private readonly guard: EnergyGuardService,
    private readonly audit: AuditService,
  ) {}

  /** `from`/`to` filter the time of the later reading of the jump. */
  @Get('held')
  list(@Query() query: Record<string, unknown>): Promise<HeldEnergyPage> {
    const { filter, status, page, pageSize } = readFilter(query);
    return this.guard.listInTime(status, 'cur_time', filter, page, pageSize);
  }

  /**
   * The lines an Energy Usage report built in the browser adds to its notes, so that they are counted and worded
   * as in the report files: kWh counters of these meters, held in the period.
   */
  @Get('report-notes')
  reportNotes(@Query() query: Record<string, unknown>): Promise<HeldReportNotes> {
    const q = new QueryReader(query);
    const deviceIds = q.idList('deviceIds', 1000, true);
    const from = q.instant('from', true);
    const to = q.instant('to', true);
    if (from && to && from >= to) q.fail('from must be earlier than to');
    q.done();
    return this.guard
      .reportNotesInTime({ deviceIds, tagKeys: ['e_act_del'], from: from!, to: to! })
      .then((notes) => ({ notes }));
  }

  @Get('held/:id')
  get(@Param('id') id: string): Promise<HeldEnergyDetail> {
    return this.guard.get(id);
  }

  /** The decisions, newest first; `from`/`to` filter the time of the decision. */
  @Get('reviews')
  log(@Query() query: Record<string, unknown>): Promise<HeldEnergyPage> {
    const { filter, page, pageSize } = readFilter(query);
    return this.guard.listInTime('reviewed', 'reviewed_at', filter, page, pageSize);
  }

  @Post('held/:id/review')
  @HttpCode(200)
  @Requires('energy.review')
  async review(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<EnergyReviewResult> {
    const request = readRequest(body);
    // the guard has put the user on the request; the name never comes from the body (shown as alarms show it)
    const by = req.user!.displayName || req.user!.username;
    const { reviewId, before, alsoClosed } = await this.guard.review(id, request, by);
    // first thing after the commit: nothing that can fail lies between the saved decision and its audit entry.
    // Like every audited action, a failed audit write is logged and does not fail the request.
    await this.audit.record(req, {
      action: 'energy_held_review',
      targetType: 'device',
      targetId: before.deviceId,
      detail: {
        ...request,
        reviewId,
        previousTime: before.previous.time,
        currentTime: before.current.time,
        previousValue: before.previous.value,
        currentValue: before.current.value,
        unit: before.unit,
        jump: before.jump,
        jumpUnit: before.jumpUnit,
        limit: before.limit,
        limitUnit: before.limitUnit,
      },
    });
    return this.guard.saved(reviewId, alsoClosed);
  }
}
