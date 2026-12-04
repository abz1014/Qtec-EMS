import { Module } from '@nestjs/common';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { SystemSettingsService } from './system-settings.service';

@Module({
  imports: [HierarchyModule],
  controllers: [SettingsController],
  providers: [SettingsService, SystemSettingsService],
  exports: [SystemSettingsService],
})
export class SettingsModule {}
