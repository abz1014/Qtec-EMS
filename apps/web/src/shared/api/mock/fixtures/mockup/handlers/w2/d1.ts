import { siteParts, type WeatherDto, type WeatherIcon } from '@qtech-ems/contracts';
import { json, type MockHandler } from '../../../../handlers/types';
import { getMockupData } from '../../demo-data';

/**
 * Fixture-mode override slot (D1). Replace the body; never re-create this file.
 *
 * `GET /weather`: the mockup's weather, with `updatedAt` taken from the fixture clock so the tile reads
 * "Updated 4 min ago" like the mockup at any time of day (the FX2 handler dates the reading from the fixed demo
 * "now", which shows hours at other clock times). `?fixtureWeather=offline` and `?fixtureWeather=none` switch
 * to the offline and not-configured shapes, as in FX2 (the flag is remembered for the tab; `off`/`0` clears it).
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

const FLAG = 'ems.fx.fixtureWeather';
const weatherMode = (url: URL): string | null => {
  const fromUrl =
    new URLSearchParams(globalThis.location?.search ?? '').get('fixtureWeather') ??
    url.searchParams.get('fixtureWeather');
  try {
    if (fromUrl !== null) {
      if (fromUrl === '' || fromUrl === '0' || fromUrl === 'off') {
        sessionStorage.removeItem(FLAG);
        return null;
      }
      sessionStorage.setItem(FLAG, fromUrl);
      return fromUrl;
    }
    return sessionStorage.getItem(FLAG);
  } catch {
    return fromUrl && fromUrl !== '0' && fromUrl !== 'off' ? fromUrl : null;
  }
};

const LOCATION = { name: 'Lahore (example)', latitude: 31.5204, longitude: 74.3587 };

export const d1Handler: MockHandler = ({ path, method, url }) => {
  if (method !== 'GET' || path !== '/weather') return undefined;
  const mode = weatherMode(url);
  const d = getMockupData();
  const w = d.weather();
  const nowReal = Date.now();
  const hour = siteParts(nowReal).h;
  if (mode === 'offline' || mode === 'none') {
    const none = mode === 'none';
    return json({
      configured: !none,
      online: false,
      location: none ? null : LOCATION,
      updatedAt: none ? null : new Date(nowReal - 3 * 3_600_000).toISOString(),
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
    } satisfies WeatherDto);
  }
  const dto: WeatherDto = {
    configured: true,
    online: true,
    location: { ...LOCATION, name: w.location },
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
