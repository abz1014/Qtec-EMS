import { Module } from '@nestjs/common';
import { ProductionCalendarController } from './production-calendar.controller';
import { ProductionCalendarService } from './production-calendar.service';

/** Production day and shifts of a site (F-1). */
@Module({
  controllers: [ProductionCalendarController],
  providers: [ProductionCalendarService],
  exports: [ProductionCalendarService],
})
export class ProductionCalendarModule {}
