import { Module } from '@nestjs/common';
import { DeviceSettingsController } from './device-settings.controller';
import { DeviceSettingsService } from './device-settings.service';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';

@Module({
  controllers: [DevicesController, DeviceSettingsController],
  providers: [DevicesService, DeviceSettingsService],
})
export class DevicesModule {}
