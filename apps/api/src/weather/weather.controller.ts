import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import type { WeatherDto, WeatherLocation } from '@qtech-ems/contracts';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { WeatherService } from './weather.service';

@Controller('weather')
export class WeatherController {
  constructor(private readonly weather: WeatherService) {}

  /** Never fails because of the internet: offline gives `online: false`, no location gives `configured: false`. */
  @Get()
  current(): Promise<WeatherDto> {
    return this.weather.get();
  }

  @Get('location')
  async location(): Promise<{ location: WeatherLocation | null }> {
    return { location: await this.weather.location() };
  }

  /** Body: a WeatherLocation, or null to clear. Audited (weather_location_update) in SystemSettingsService.set. */
  @Put('location')
  @Requires('settings.write')
  async setLocation(
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<{ location: WeatherLocation | null }> {
    return { location: await this.weather.setLocation(body as WeatherLocation | null, req) };
  }
}
