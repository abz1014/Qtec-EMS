import { Module } from '@nestjs/common';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { SecurityController } from './security.controller';
import { SecuritySettingsService } from './security-settings.service';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { SystemSettingsService } from './system-settings.service';

@Module({
  imports: [HierarchyModule],
  controllers: [SettingsController, SecurityController],
  providers: [SettingsService, SystemSettingsService, SecuritySettingsService],
  exports: [SystemSettingsService, SettingsService],
})
export class SettingsModule {}
