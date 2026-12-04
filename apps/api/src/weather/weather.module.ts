import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { WeatherController } from './weather.controller';
import { WeatherService } from './weather.service';

/** Open-Meteo weather for the site location (system setting `weather_location`). */
@Module({
  imports: [SettingsModule],
  controllers: [WeatherController],
  providers: [WeatherService],
  exports: [WeatherService],
})
export class WeatherModule {}
