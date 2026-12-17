import { Module } from '@nestjs/common';
import { OverviewController } from './overview.controller';
import { ProductionCalendarModule } from '../production-calendar/production-calendar.module';
import { OverviewService } from './overview.service';

@Module({
  imports: [ProductionCalendarModule],
  controllers: [OverviewController],
  providers: [OverviewService],
})
export class OverviewModule {}
