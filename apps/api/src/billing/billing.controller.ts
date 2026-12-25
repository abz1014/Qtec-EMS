import {
  Body,
  Controller,
  Delete,
  Get,
  InternalServerErrorException,
  Logger,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { UtilityBillingResponse } from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { BillingService, type Change } from './billing.service';

const by = (req: AuthedRequest) => req.user?.username ?? null;

const log = new Logger('Billing');

/** The new state, read only after the change is committed and audited: a failed read must not lose the entry. */
async function shown(c: Change): Promise<UtilityBillingResponse> {
  try {
    return await c.show();
  } catch (err) {
    log.warn(`${c.audit.action} saved but not read back: ${(err as Error).message}`);
    throw new InternalServerErrorException(
      'Your change was saved, but it could not be shown. Reload the page.',
    );
  }
}

/**
 * The utility connections of a site (F-4). Reads: any signed-in user. Bill dates: engineer. Everything else: admin.
 * Every write is audited with the old and new values and answers with the site's new state.
 */
@Controller('billing/sites/:siteId')
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  get(@Param('siteId') siteId: string): Promise<UtilityBillingResponse> {
    return this.billing.get(siteId);
  }

  @Post('connections')
  @Requires('billing.manage')
  async create(@Param('siteId') siteId: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const c = await this.billing.createConnection(siteId, body, by(req));
    await this.audit.record(req, c.audit);
    return shown(c);
  }

  @Put('connections/:id')
  @Requires('billing.manage')
  async update(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    const c = await this.billing.updateConnection(siteId, id, body, by(req));
    await this.audit.record(req, c.audit);
    return shown(c);
  }

  @Delete('connections/:id')
  @Requires('billing.manage')
  async remove(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Query('revision') revision: unknown,
    @Req() req: AuthedRequest,
  ) {
    const c = await this.billing.deleteConnection(siteId, id, revision);
    await this.audit.record(req, c.audit);
    return shown(c);
  }

  @Put('connections/:id/incomers')
  @Requires('billing.manage')
  async incomers(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    const c = await this.billing.setIncomers(siteId, id, body, by(req));
    await this.audit.record(req, c.audit);
    return shown(c);
  }

  @Post('connections/:id/sanctioned-loads')
  @Requires('billing.manage')
  async addLoad(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    const c = await this.billing.addLoad(siteId, id, body, by(req));
    await this.audit.record(req, c.audit);
    return shown(c);
  }

  @Put('connections/:id/sanctioned-loads/:loadId')
  @Requires('billing.manage')
  async updateLoad(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Param('loadId') loadId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    const c = await this.billing.updateLoad(siteId, id, loadId, body, by(req));
    await this.audit.record(req, c.audit);
    return shown(c);
  }

  @Delete('connections/:id/sanctioned-loads/:loadId')
  @Requires('billing.manage')
  async deleteLoad(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Param('loadId') loadId: string,
    @Query('revision') revision: unknown,
    @Req() req: AuthedRequest,
  ) {
    const c = await this.billing.deleteLoad(siteId, id, loadId, revision, by(req));
    await this.audit.record(req, c.audit);
    return shown(c);
  }

  @Post('connections/:id/bill-dates')
  @Requires('billing.dates.write')
  async addDate(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    const c = await this.billing.addDate(siteId, id, body, by(req));
    await this.audit.record(req, c.audit);
    return shown(c);
  }

  @Put('connections/:id/bill-dates/:date')
  @Requires('billing.dates.write')
  async moveDate(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Param('date') date: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    const c = await this.billing.moveDate(siteId, id, date, body, by(req));
    await this.audit.record(req, c.audit);
    return shown(c);
  }

  @Delete('connections/:id/bill-dates/:date')
  @Requires('billing.dates.write')
  async deleteDate(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Param('date') date: string,
    @Req() req: AuthedRequest,
  ) {
    const c = await this.billing.deleteDate(siteId, id, date, by(req));
    await this.audit.record(req, c.audit);
    return shown(c);
  }
}
