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
  EnergyReviewRequestSchema,
  HELD_ENERGY_PAGE_SIZE,
  HELD_ENERGY_PAGE_SIZE_MAX,
  HeldEnergy,
  HeldEnergyDetail,
  HeldEnergyPage,
} from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { formatIssues } from '../common/zod';
import { EnergyGuardService } from './energy-guard.service';

function readFilter(query: Record<string, unknown>) {
  const q = new QueryReader(query);
  const filter = {
    siteId: q.id('siteId', false),
    deviceId: q.id('deviceId', false),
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
    return this.guard.list(status, 'cur_time', filter, page, pageSize);
  }

  @Get('held/:id')
  get(@Param('id') id: string): Promise<HeldEnergyDetail> {
    return this.guard.get(id);
  }

  /** The decisions, newest first; `from`/`to` filter the time of the decision. */
  @Get('reviews')
  log(@Query() query: Record<string, unknown>): Promise<HeldEnergyPage> {
    const { filter, page, pageSize } = readFilter(query);
    return this.guard.list('reviewed', 'reviewed_at', filter, page, pageSize);
  }

  @Post('held/:id/review')
  @HttpCode(200)
  @Requires('energy.review')
  async review(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<HeldEnergy> {
    const parsed = EnergyReviewRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    // the guard has put the user on the request; the name never comes from the body
    const res = await this.guard.review(id, parsed.data, req.user!.username);
    await this.audit.record(req, {
      action: 'energy_held_review',
      targetType: 'device',
      targetId: res.deviceId,
      detail: {
        ...parsed.data,
        reviewId: res.review!.id,
        previousTime: res.previous.time,
        currentTime: res.current.time,
        jumpKwh: res.jumpKwh,
      },
    });
    return res;
  }
}
