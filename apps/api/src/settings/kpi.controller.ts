import { Body, Controller, Get, Put, Query, Req } from '@nestjs/common';
import type { KpiDenominatorsResponse } from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { KpiService } from './kpi.service';

/** KPI inputs (B5.7a). Reads need `data.read`, saves `settings.write`; one `kpi_denominator_update` per save. */
@Controller('kpi-denominators')
export class KpiController {
  constructor(
    private readonly kpi: KpiService,
    private readonly audit: AuditService,
  ) {}

  /** Entries with `from <= periodStart < to` (both optional), ordered by id then period. */
  @Get()
  @Requires('data.read')
  async list(@Query() q: Record<string, unknown>): Promise<KpiDenominatorsResponse> {
    const r = new QueryReader(q);
    const from = r.instant('from', false);
    const to = r.instant('to', false);
    r.done();
    return { entries: await this.kpi.list(this.siteId(q), from, to) };
  }

  @Put()
  @Requires('settings.write')
  async put(
    @Body() body: unknown,
    @Query() q: Record<string, unknown>,
    @Req() req: AuthedRequest,
  ): Promise<KpiDenominatorsResponse> {
    const { entries, audit } = await this.kpi.put(this.siteId(q), body, req);
    if (audit && (audit.upserted > 0 || audit.removed > 0)) {
      await this.audit.record(req, {
        action: 'kpi_denominator_update',
        targetType: 'kpi_denominator',
        targetId: 'kpi',
        detail: audit,
      });
    }
    return { entries };
  }

  private siteId(q: Record<string, unknown>): string | undefined {
    return typeof q.siteId === 'string' && q.siteId !== '' ? q.siteId : undefined;
  }
}
