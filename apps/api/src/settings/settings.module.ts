import { Module } from '@nestjs/common';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { KpiController } from './kpi.controller';
import { KpiService } from './kpi.service';
import { SecurityController } from './security.controller';
import { SecuritySettingsService } from './security-settings.service';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { SystemSettingsService } from './system-settings.service';

@Module({
  imports: [HierarchyModule],
  controllers: [SettingsController, SecurityController, KpiController],
  providers: [SettingsService, SystemSettingsService, SecuritySettingsService, KpiService],
  exports: [SystemSettingsService, SettingsService],
})
export class SettingsModule {}
