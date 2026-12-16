import { Module } from '@nestjs/common';
import { HistoryModule } from '../history/history.module';
import { DeviceRetirementController } from './device-retirement.controller';
import { DeviceSettingsController } from './device-settings.controller';
import { DeviceSettingsService } from './device-settings.service';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';

@Module({
  imports: [HistoryModule],
  controllers: [DevicesController, DeviceSettingsController, DeviceRetirementController],
  providers: [DevicesService, DeviceSettingsService],
})
export class DevicesModule {}
