import { Controller, Get, Param, Query } from '@nestjs/common';
import { DeviceIdPipe } from '../devices/id.pipe';
import { TagKeyPipe } from './tag-key.pipe';
import { DataHealthService } from './data-health.service';
import {
  parseDataHealthQuery,
  parseEnergyQuery,
  parseEventsQuery,
  parseTrendQuery,
  Query as Q,
} from './dto';
import { EnergyService } from './energy.service';
import { EventsService } from './events.service';
import { TrendService } from './trend.service';
import { TrendsBatchService, parseTrendsBatchQuery } from './trends-batch.service';
import { StatsService, parseStatsQuery } from './stats.service';

@Controller()
export class HistoryController {
  constructor(
    private readonly trends: TrendService,
    private readonly energy: EnergyService,
    private readonly events: EventsService,
    private readonly dataHealth: DataHealthService,
    private readonly trendsBatch: TrendsBatchService,
    private readonly stats: StatsService,
  ) {}

  @Get('devices/:id/tags/:key/trend')
  trend(
    @Param('id', DeviceIdPipe) id: string,
    @Param('key', TagKeyPipe) key: string,
    @Query() query: Q,
  ) {
    return this.trends.trend(id, key, parseTrendQuery(query));
  }

  @Get('trends')
  trendBatch(@Query() query: Q) {
    return this.trendsBatch.batch(parseTrendsBatchQuery(query));
  }

  @Get('devices/:id/stats')
  deviceStats(@Param('id', DeviceIdPipe) id: string, @Query() query: Q) {
    const q = parseStatsQuery(query);
    return this.stats.stats(id, q.keys, q.from, q.to);
  }

  @Get('energy')
  energySeries(@Query() query: Q) {
    return this.energy.energy(parseEnergyQuery(query));
  }

  @Get('events')
  eventList(@Query() query: Q) {
    return this.events.list(parseEventsQuery(query));
  }

  @Get('data-health')
  dataHealthSummary(@Query() query: Q) {
    return this.dataHealth.summary(parseDataHealthQuery(query));
  }
}
