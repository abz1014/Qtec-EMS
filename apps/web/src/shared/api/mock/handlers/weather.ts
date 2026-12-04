import type { WeatherDto, WeatherLocation } from '@qtech-ems/contracts';
import { json, type MockHandler } from './types';

const DEFAULT_LOCATION: WeatherLocation = { name: 'Lahore', latitude: 31.5204, longitude: 74.3587 };

let location: WeatherLocation | null = DEFAULT_LOCATION;

/** Deterministic mock weather (a hot, mostly clear day) so the tile has something to show. */
export function mockWeather(loc: WeatherLocation | null = location): WeatherDto {
  if (!loc) {
    return {
      configured: false,
      online: false,
      location: null,
      updatedAt: null,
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
  }
  return {
    configured: true,
    online: true,
    location: loc,
    updatedAt: new Date().toISOString(),
    isDay: true,
    tempC: 31,
    feelsC: 34,
    condition: 'Partly cloudy',
    icon: 'partly_cloudy',
    windKmh: 12,
    windDirDeg: 250,
    rainChancePct: 10,
    today: { highC: 36, lowC: 25 },
    tomorrow: { highC: 35, lowC: 24 },
    yesterday: { highC: 34, lowC: 24 },
    yesterdayRainMm: 0,
  };
}

/** Real-mode mock handler for /weather (owner: W1). */
export const weatherHandler: MockHandler = ({ path, method, body }) => {
  if (path === '/weather' && method === 'GET') return json(mockWeather());
  if (path === '/weather/location' && method === 'GET') return json({ location });
  if (path === '/weather/location' && method === 'PUT') {
    if (body === null) {
      location = null;
      return json({ location });
    }
    const b = body as Partial<WeatherLocation> | undefined;
    if (
      !b ||
      typeof b.name !== 'string' ||
      !b.name.trim() ||
      typeof b.latitude !== 'number' ||
      typeof b.longitude !== 'number' ||
      Math.abs(b.latitude) > 90 ||
      Math.abs(b.longitude) > 180
    ) {
      return json({ statusCode: 400, error: 'Bad Request', message: 'invalid location' }, 400);
    }
    location = { name: b.name.trim(), latitude: b.latitude, longitude: b.longitude };
    return json({ location });
  }
  return undefined;
};
