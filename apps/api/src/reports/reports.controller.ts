import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { ReportModel, ReportRunDto, ReportTemplateInfo } from '@qtech-ems/contracts';
import type { FastifyReply } from 'fastify';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { DEV_USER } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { SystemSettingsService } from '../settings/system-settings.service';
import { ReportRateLimitError } from './report.model';
import { REPORT_LIST_DEFAULT, REPORT_LIST_MAX, ReportsService } from './reports.service';

/** A cap answers 429 with `Retry-After`; every other error goes to the exception filter. */
function limited(e: unknown, reply: FastifyReply): never {
  if (e instanceof ReportRateLimitError) {
    void reply.header('Retry-After', String(e.retryAfterSeconds));
    throw new HttpException(e.message, HttpStatus.TOO_MANY_REQUESTS);
  }
  throw e;
}

/** Content-Disposition for a server-made file name (`^[a-z0-9.-]+$`, RFC 6266 `filename` and `filename*`). */
export function attachment(name: string): string {
  return `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Reports (B5.4e). Every route needs `reports.run` (viewer); who may see a run is decided in the service:
 * the requester, or `reports.read.all` (engineer).
 */
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly settings: SystemSettingsService,
  ) {}

  private user(req: AuthedRequest) {
    return req.user ?? DEV_USER;
  }

  @Get('templates')
  @Requires('data.read')
  async templates(): Promise<ReportTemplateInfo[]> {
    return this.reports.templates(await this.settings.get('report_retention_days'));
  }

  /** Read-only (allowlisted in audit-allowlist.ts): builds the model and returns it, stores nothing. */
  @Post('preview')
  @HttpCode(200)
  @Requires('reports.run')
  async preview(
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ReportModel> {
    try {
      return await this.reports.preview(this.user(req), body);
    } catch (e) {
      return limited(e, reply);
    }
  }

  /** Audited in ReportsService.submit (`report_run`, outcome queued) with the row, in one admission. */
  @Post('runs')
  @HttpCode(202)
  @Requires('reports.run')
  async submit(
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ReportRunDto> {
    try {
      return await this.reports.submit(this.user(req), body, req);
    } catch (e) {
      return limited(e, reply);
    }
  }

  @Get('runs')
  @Requires('reports.run')
  list(@Query() q: Record<string, unknown>, @Req() req: AuthedRequest): Promise<ReportRunDto[]> {
    const r = new QueryReader(q);
    const limit = r.int('limit', { min: 1, max: REPORT_LIST_MAX, default: REPORT_LIST_DEFAULT });
    const before = r.id('before', false);
    r.done();
    return this.reports.list(this.user(req), { limit: limit as number, before });
  }

  @Get('runs/:id')
  @Requires('reports.run')
  get(@Param('id') id: string, @Req() req: AuthedRequest): Promise<ReportRunDto> {
    return this.reports.get(this.user(req), id);
  }

  @Get('runs/:id/file')
  @Requires('reports.run')
  async file(
    @Param('id') id: string,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Buffer> {
    const f = await this.reports.file(this.user(req), id);
    void reply
      .header('Content-Type', f.contentType)
      .header('Content-Disposition', attachment(f.fileName))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store');
    return f.bytes;
  }
}
