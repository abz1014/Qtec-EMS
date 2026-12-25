import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Put,
  Req,
} from '@nestjs/common';
import { DeviceRetirementUpdateSchema } from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';
import { DataHealthService } from '../history/data-health.service';
import { DeviceIdPipe } from './id.pipe';

/**
 * The retirement date of a retired meter (C-4, OD-05). The meter is retired by the collector sync (device
 * `enabled = false`); this route only records WHEN, which decides which past totals still count it.
 */
@Controller('devices')
export class DeviceRetirementController {
  constructor(
    private readonly repo: HierarchyRepository,
    private readonly audit: AuditService,
    private readonly dataHealth: DataHealthService,
  ) {}

  /** The time of the last good reading, suggested as the retirement date (owner answer 8). Writes nothing. */
  @Get(':id/retirement')
  @Requires('devices.retirement.write')
  async suggestion(
    @Param('id', DeviceIdPipe) id: string,
  ): Promise<{ deviceId: string; lastGoodAt: string | null }> {
    const at = await this.repo.lastGoodReading(id);
    if (at === 'not_found') throw new NotFoundException(`device "${id}" not found`);
    return { deviceId: id, lastGoodAt: at === null ? null : at.toISOString() };
  }

  /**
   * A date set in the minute of the last good reading is stored as the end of that minute, so that the reading (and the
   * demand interval it completes) is counted (owner, 2026-12-25). The stored moment itself is still not counted.
   */
  private async countLastReading(id: string, at: Date): Promise<Date> {
    const last = await this.repo.lastGoodReading(id);
    const minute = (d: Date) => Math.floor(d.getTime() / 60_000);
    return last instanceof Date && minute(at) === minute(last)
      ? new Date((minute(last) + 1) * 60_000)
      : at;
  }

  /** `retiredAt` an ISO instant sets the date, null clears it (the meter is then never counted). */
  @Put(':id/retirement')
  @Requires('devices.retirement.write')
  async put(
    @Param('id', DeviceIdPipe) id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<{ deviceId: string; retiredAt: string | null }> {
    const parsed = DeviceRetirementUpdateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    let at = parsed.data.retiredAt === null ? null : new Date(parsed.data.retiredAt);
    if (at !== null && at.getTime() > Date.now()) {
      // owner answer 87
      throw new BadRequestException('a retirement date cannot be in the future');
    }
    if (at !== null) at = await this.countLastReading(id, at);
    const res = await this.repo.setDeviceRetirement(id, at, req.user?.id ?? null);
    if (res.status === 'not_found') throw new NotFoundException(`device "${id}" not found`);
    if (res.status === 'not_retired') {
      throw new ConflictException(`device "${id}" is not retired; only a retired meter has a date`);
    }
    // data health is cached for a minute; the date decides which time it judges
    this.dataHealth.clearCache();
    const retiredAt = at === null ? null : at.toISOString();
    await this.audit.record(req, {
      action: 'device_retirement_update',
      targetType: 'device',
      targetId: id,
      detail: {
        retiredAt,
        previousRetiredAt: res.previous === null ? null : res.previous.toISOString(),
      },
    });
    return { deviceId: id, retiredAt };
  }
}
