import { Module } from '@nestjs/common';
import { PgEnergyReviewRepository } from '../app-db/pg-energy-review.repositories';
import { EnergyGuardController } from './energy-guard.controller';
import { EnergyGuardService } from './energy-guard.service';

/** Review of held energy readings (Max kW guard, C-1). PostgreSQL only. */
@Module({
  controllers: [EnergyGuardController],
  providers: [PgEnergyReviewRepository, EnergyGuardService],
  exports: [EnergyGuardService],
})
export class EnergyGuardModule {}
