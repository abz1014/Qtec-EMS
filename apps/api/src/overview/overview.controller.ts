import { Controller, Get, Param } from '@nestjs/common';
import { DeviceIdPipe } from '../devices/id.pipe';
import { OverviewService } from './overview.service';

@Controller()
export class OverviewController {
  constructor(private readonly overview: OverviewService) {}

  @Get('devices/:id/latest')
  latest(@Param('id', DeviceIdPipe) id: string) {
    return this.overview.latest(id);
  }

  @Get('overview')
  get() {
    return this.overview.overview();
  }
}
