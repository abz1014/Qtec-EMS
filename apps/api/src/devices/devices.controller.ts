import { Controller, Get, Param } from '@nestjs/common';
import { DevicesService } from './devices.service';
import { DeviceIdPipe } from './id.pipe';

@Controller('devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  list() {
    return this.devices.list();
  }

  @Get(':id')
  get(@Param('id', DeviceIdPipe) id: string) {
    return this.devices.get(id);
  }

  @Get(':id/tags')
  tags(@Param('id', DeviceIdPipe) id: string) {
    return this.devices.tags(id);
  }
}
