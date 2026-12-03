import { Module } from '@nestjs/common';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

@Module({
  imports: [HierarchyModule],
  controllers: [SettingsController],
  providers: [SettingsService],
})
export class SettingsModule {}
