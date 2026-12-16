import { Module } from '@nestjs/common';
import { DeviceRetirementController } from './device-retirement.controller';
import { DeviceSettingsController } from './device-settings.controller';
import { DeviceSettingsService } from './device-settings.service';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';

@Module({
  controllers: [DevicesController, DeviceSettingsController, DeviceRetirementController],
  providers: [DevicesService, DeviceSettingsService],
})
export class DevicesModule {}
