import type { WeatherDto, WeatherIcon } from '@qtech-ems/contracts';
import { json, type MockHandler } from '../../../../handlers/types';
import { getMockupData } from '../../demo-data';

/**
 * Fixture-mode override slot (D1). Replace the body; never re-create this file.
 *
 * `GET /weather` (the live default): the mockup's weather, with `updatedAt` taken from the fixture clock so the
 * tile reads "Updated 4 min ago" like the mockup at any time of day. The FX2 weather handler dates the reading
 * from the fixed demo "now" instead, which shows hours at other clock times. The `?fixtureWeather=offline|none`
 * switches are left to FX2 (return undefined).
 */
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

const flagged = (): boolean => {
  try {
    return (
      new URLSearchParams(globalThis.location?.search ?? '').has('fixtureWeather') ||
      sessionStorage.getItem('ems.fx.fixtureWeather') !== null
    );
  } catch {
    return false;
  }
};

export const d1Handler: MockHandler = ({ path, method }) => {
  if (method !== 'GET' || path !== '/weather' || flagged()) return undefined;
  const d = getMockupData();
  const w = d.weather();
  const nowReal = Date.now();
  const hour = new Date(nowReal + 5 * 3_600_000).getUTCHours();
  const dto: WeatherDto = {
    configured: true,
    online: true,
    location: { name: w.location, latitude: 31.5204, longitude: 74.3587 },
    updatedAt: new Date(nowReal - w.updatedMinAgo * 60_000).toISOString(),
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
  return json(dto);
};
