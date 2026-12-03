import { Module } from '@nestjs/common';
import { DataHealthService } from './data-health.service';
import { EnergyService } from './energy.service';
import { EventsService } from './events.service';
import { HistoryController } from './history.controller';
import { TrendService } from './trend.service';

@Module({
  controllers: [HistoryController],
  providers: [TrendService, EnergyService, EventsService, DataHealthService],
})
export class HistoryModule {}
