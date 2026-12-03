import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { AlarmOutputsPutSchema, AlarmOutputTestSchema } from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { formatIssues } from '../common/zod';
import { AlarmOutputService } from './alarm-outputs.service';

/** Alarm outputs: admin only (outputs.manage). The one write path to the plant (EMS-DOC-001). */
@Controller('alarm-outputs')
export class AlarmOutputsController {
  constructor(
    private readonly outputs: AlarmOutputService,
    private readonly audit: AuditService,
  ) {}

  private site(q: Record<string, unknown>): string | undefined {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    r.done();
    return siteId;
  }

  @Get()
  @Requires('outputs.manage')
  list(@Query() q: Record<string, unknown>) {
    return this.outputs.list(this.site(q));
  }

  @Put()
  @Requires('outputs.manage')
  async put(@Query() q: Record<string, unknown>, @Body() body: unknown, @Req() req: AuthedRequest) {
    const parsed = AlarmOutputsPutSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const res = await this.outputs.replace(this.site(q), parsed.data);
    await this.audit.record(req, {
      action: 'alarm_output_update',
      targetType: 'alarm_outputs',
      detail: {
        outputs: res.outputs.map((o) => ({
          id: o.id,
          enabled: o.enabled,
          target: `${o.host}:${o.port}/${o.unitId}`,
          kind: o.kind,
          address: o.address,
          mode: o.mode,
        })),
      },
    });
    return res;
  }

  @Get('status')
  @Requires('outputs.manage')
  status(@Query() q: Record<string, unknown>) {
    return this.outputs.status(this.site(q));
  }

  @Post(':id/test')
  @Requires('outputs.manage')
  async test(
    @Param('id') id: string,
    @Query() q: Record<string, unknown>,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    const parsed = AlarmOutputTestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const site = this.site(q);
    let outcome = 'ok';
    try {
      return await this.outputs.test(site, id, parsed.data.state);
    } catch (e) {
      outcome = (e as Error).message;
      throw e;
    } finally {
      await this.audit.record(req, {
        action: 'alarm_output_test',
        targetType: 'alarm_output',
        targetId: id,
        detail: { state: parsed.data.state, outcome },
      });
    }
  }
}
