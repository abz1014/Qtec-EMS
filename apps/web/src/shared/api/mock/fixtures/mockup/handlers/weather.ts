import type { WeatherDto, WeatherIcon } from '@qtech-ems/contracts';
import { json, type MockHandler } from '../../../handlers/types';
import { data, fixtureFlag, isoOf } from './fxCommon';

/** Demo site location: the mockup's "Lahore (example)". Not a product default. */
export const FX_WEATHER_LOCATION = {
  name: 'Lahore (example)',
  latitude: 31.5204,
  longitude: 74.3587,
};

const ICON: Record<string, WeatherIcon> = {
  clear: 'clear',
  partly: 'partly_cloudy',
  cloudy: 'cloudy',
  fog: 'fog',
  drizzle: 'drizzle',
  rain: 'rain',
  snow: 'snow',
  thunder: 'thunder',
};

/** The weather of the mockup (`weather()` in the demo data). `?fixtureWeather=offline` / `none` switch the shape. */
export function fxWeather(mode: string | null, realNowMs: number = Date.now()): WeatherDto {
  const d = data();
  const w = d.weather();
  const pkt = d.clockNow(realNowMs);
  const hour = new Date(pkt).getUTCHours();
  const empty: WeatherDto = {
    configured: true,
    online: false,
    location: FX_WEATHER_LOCATION,
    updatedAt: isoOf(d.NOW - 3 * 3_600_000),
    isDay: null,
    tempC: null,
    feelsC: null,
    condition: null,
    icon: null,
    windKmh: null,
    windDirDeg: null,
    rainChancePct: null,
    today: null,
    tomorrow: null,
    yesterday: null,
    yesterdayRainMm: null,
  };
  if (mode === 'none') return { ...empty, configured: false, location: null, updatedAt: null };
  if (mode === 'offline') return empty;
  return {
    configured: true,
    online: true,
    location: FX_WEATHER_LOCATION,
    updatedAt: isoOf(d.NOW - w.updatedMinAgo * 60_000),
    isDay: hour >= 6 && hour < 18,
    tempC: w.tempC,
    feelsC: w.feelsC,
    condition: w.condition,
    icon: ICON[w.icon] ?? 'partly_cloudy',
    windKmh: w.windKmh,
    windDirDeg: w.windDirDeg,
    rainChancePct: w.rainChancePct,
    today: { highC: w.today.high, lowC: w.today.low },
    tomorrow: { highC: w.tomorrow.high, lowC: w.tomorrow.low },
    yesterday: { highC: w.yesterday.high, lowC: w.yesterday.low },
    yesterdayRainMm: w.yesterdayRainMm,
  };
}

/** GET /weather and GET /weather/location. Writes fall through to the plain mock handler. */
export const weatherHandler: MockHandler = ({ path, method, url }) => {
  if (method !== 'GET') return undefined;
  if (path === '/weather') return json(fxWeather(fixtureFlag('fixtureWeather', { url })));
  if (path === '/weather/location') {
    const mode = fixtureFlag('fixtureWeather', { url });
    return json(mode === 'none' ? null : FX_WEATHER_LOCATION);
  }
  return undefined;
};
