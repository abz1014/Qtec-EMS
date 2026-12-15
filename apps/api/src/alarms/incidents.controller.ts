import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import type {
  IncidentAlarmsResponse,
  IncidentDetailDto,
  IncidentListResponse,
} from '@qtech-ems/contracts';
import { IncidentRepository } from '../app-db/alarm.repositories';
import { QueryReader } from '../common/query-reader';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { incidentToDto } from './alarm-mapper';
import { AlarmsService } from './alarms.service';
import { idParam } from './alarm-http';

const encode = (i: { startedAt: Date; id: string }): string =>
  Buffer.from(`${i.startedAt.toISOString()}|${i.id}`).toString('base64url');

function decode(c: string): { startedAt: Date; id: string } {
  const [iso, id] = Buffer.from(c, 'base64url').toString().split('|');
  const d = new Date(iso ?? '');
  if (!id || Number.isNaN(d.getTime())) throw new BadRequestException('invalid cursor');
  return { startedAt: d, id };
}

/** Incidents (alarms the engine grouped). Read only: data.read. */
@Controller('incidents')
export class IncidentsController {
  constructor(
    private readonly incidents: IncidentRepository,
    private readonly hierarchy: HierarchyService,
    private readonly alarms_: AlarmsService,
  ) {}

  @Get()
  async list(@Query() q: Record<string, unknown>): Promise<IncidentListResponse> {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    const open = r.oneOf('open', ['true', 'false'] as const, false);
    const from = r.instant('from', false);
    const to = r.instant('to', false);
    const limit = r.int('limit', { min: 1, max: 200, default: 50 }) ?? 50;
    const cursor = typeof q['cursor'] === 'string' ? q['cursor'] : undefined;
    r.done();
    const site = await this.hierarchy.resolveSite(siteId);
    const page = await this.incidents.list(site, {
      ...(open === undefined ? {} : { open: open === 'true' }),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(cursor ? { after: decode(cursor) } : {}),
      limit,
    });
    return {
      items: page.items.map(incidentToDto),
      nextCursor: page.next ? encode(page.next) : null,
    };
  }

  @Get(':id/alarms')
  async alarms(
    @Param('id') id: string,
    @Query() q: Record<string, unknown>,
  ): Promise<IncidentAlarmsResponse> {
    const r = new QueryReader(q);
    const limit = r.int('limit', { min: 1, max: 200, default: 50 }) ?? 50;
    const cursor = typeof q['cursor'] === 'string' ? q['cursor'] : undefined;
    if (q['cursor'] !== undefined && cursor === undefined) r.fail('cursor must be given once');
    r.done();
    const page = await this.alarms_.incidentAlarms(idParam(id), limit, cursor);
    if (!page) throw new NotFoundException(`incident "${id}" not found`);
    return page;
  }

  @Get(':id')
  async get(@Param('id') id: string): Promise<IncidentDetailDto> {
    const i = await this.incidents.get(idParam(id));
    if (!i) throw new NotFoundException(`incident "${id}" not found`);
    return { ...incidentToDto(i), alarmIds: i.alarmIds };
  }
}
