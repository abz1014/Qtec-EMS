import type { WeatherLocation } from '@qtech-ems/contracts';
import type { AppConfig } from '../config';
import type { SystemSettingsService } from '../settings/system-settings.service';
import { describeWmo, parseOpenMeteo } from './weather.mapping';
import { WEATHER_RETRY_MS, WEATHER_STALE_MS, WeatherService } from './weather.service';

const LAHORE: WeatherLocation = { name: 'Lahore', latitude: 31.5204, longitude: 74.3587 };

const BODY = {
  current: {
    temperature_2m: 31.4,
    apparent_temperature: 35,
    weather_code: 2,
    wind_speed_10m: 12.5,
    wind_direction_10m: 250,
    is_day: 1,
  },
  daily: {
    temperature_2m_max: [34, 36, 35],
    temperature_2m_min: [24, 25, 24],
    precipitation_probability_max: [0, 20, 40],
    precipitation_sum: [1.2, 0, 0],
  },
};

const okRes = (body: unknown = BODY) =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

function make(over: Partial<AppConfig> = {}, loc: WeatherLocation | null = LAHORE) {
  const state = { loc };
  const settings = {
    get: jest.fn(async () => state.loc),
    set: jest.fn(async (_k: string, v: WeatherLocation | null) => {
      state.loc = v;
      return v;
    }),
  } as unknown as SystemSettingsService;
  const cfg = { databaseUrl: '', host: '', port: 0, allowRemote: false, ...over } as AppConfig;
  return { svc: new WeatherService(settings, cfg), settings, state };
}

describe('weather mapping', () => {
  it('maps WMO codes', () => {
    expect(describeWmo(0).icon).toBe('clear');
    expect(describeWmo(2).icon).toBe('partly_cloudy');
    expect(describeWmo(3).icon).toBe('cloudy');
    expect(describeWmo(45).icon).toBe('fog');
    expect(describeWmo(53).icon).toBe('drizzle');
    expect(describeWmo(63).icon).toBe('rain');
    expect(describeWmo(81).icon).toBe('rain');
    expect(describeWmo(73).icon).toBe('snow');
    expect(describeWmo(95).icon).toBe('thunder');
  });
  it('parses yesterday/today/tomorrow from daily indexes 0/1/2', () => {
    const p = parseOpenMeteo(BODY)!;
    expect(p).toMatchObject({
      tempC: 31.4,
      feelsC: 35,
      isDay: true,
      icon: 'partly_cloudy',
      windKmh: 12.5,
      rainChancePct: 20,
      yesterdayRainMm: 1.2,
      yesterday: { highC: 34, lowC: 24 },
      today: { highC: 36, lowC: 25 },
      tomorrow: { highC: 35, lowC: 24 },
    });
  });
  it('rejects bodies without a current temperature', () => {
    expect(parseOpenMeteo({})).toBeNull();
    expect(parseOpenMeteo(null)).toBeNull();
    expect(parseOpenMeteo({ current: { temperature_2m: 'x' } })).toBeNull();
  });
});

describe('WeatherService', () => {
  let fetchMock: jest.SpyInstance;
  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => okRes());
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('success: calls Open-Meteo with the documented query and maps the result', async () => {
    const { svc } = make();
    const dto = await svc.get();
    expect(dto).toMatchObject({
      configured: true,
      online: true,
      tempC: 31.4,
      icon: 'partly_cloudy',
    });
    expect(dto.location).toEqual(LAHORE);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin).toBe('https://api.open-meteo.com');
    expect(url.pathname).toBe('/v1/forecast');
    expect(url.searchParams.get('timezone')).toBe('Asia/Karachi');
    expect(url.searchParams.get('past_days')).toBe('1');
    expect(url.searchParams.get('forecast_days')).toBe('2');
    expect(url.searchParams.get('latitude')).toBe('31.5204');
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('serves the cache without refetching within 15 minutes', async () => {
    const { svc } = make();
    await svc.get();
    await svc.get();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('no location: not configured, no fetch', async () => {
    const { svc } = make({}, null);
    const dto = await svc.get();
    expect(dto).toMatchObject({ configured: false, online: false, tempC: null, location: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('network failure or timeout: offline, never throws, and is not retried for a minute', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    fetchMock.mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
    const { svc } = make();
    const dto = await svc.get();
    expect(dto).toMatchObject({ configured: true, online: false, tempC: null, icon: null });
    await svc.get();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    jest.setSystemTime(Date.now() + WEATHER_RETRY_MS + 1);
    await svc.get();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('HTTP error and malformed body are offline', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 } as Response);
    const a = make();
    expect((await a.svc.get()).online).toBe(false);
    fetchMock.mockResolvedValueOnce(okRes({ nope: 1 }));
    const b = make();
    expect((await b.svc.get()).online).toBe(false);
  });

  it('cache older than 45 minutes is offline (values hidden, updatedAt kept)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    const { svc } = make();
    expect((await svc.get()).online).toBe(true);
    fetchMock.mockRejectedValue(new Error('down'));
    jest.setSystemTime(Date.now() + WEATHER_STALE_MS + 1000);
    const dto = await svc.get();
    expect(dto.online).toBe(false);
    expect(dto.tempC).toBeNull();
    expect(dto.updatedAt).not.toBeNull();
  });

  it('a location change drops the cache and refetches', async () => {
    const { svc } = make();
    await svc.get();
    await svc.setLocation({ name: 'Karachi', latitude: 24.86, longitude: 67.01 }, {
      user: { id: 'u', username: 'a' },
    } as never);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetchMock.mock.calls[1][0])).searchParams.get('latitude')).toBe('24.86');
    expect((await svc.get()).location?.name).toBe('Karachi');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('disabled flag: configured but offline and never fetches', async () => {
    const { svc } = make({ weatherEnabled: false });
    const dto = await svc.get();
    expect(dto).toMatchObject({ configured: true, online: false });
    svc.onModuleInit();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an unreadable setting yields not configured instead of throwing', async () => {
    const { svc, settings } = make();
    (settings.get as jest.Mock).mockRejectedValue(new Error('db down'));
    expect((await svc.get()).configured).toBe(false);
  });
});
