import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import {
  WEATHER_REFRESH_MINUTES,
  type WeatherDto,
  type WeatherLocation,
} from '@qtech-ems/contracts';
import type { AuthedRequest } from '../auth/auth.guard';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { ParsedWeather, parseOpenMeteo } from './weather.mapping';

export const OPEN_METEO_URL = 'https://api.open-meteo.com';
export const WEATHER_TIMEOUT_MS = 5_000;
/** The cache is served (marked online) for this long after the last successful fetch. */
export const WEATHER_STALE_MS = 45 * 60_000;
/** After a failed fetch no new attempt is made for this long (an offline site must not wait 5 s per request). */
export const WEATHER_RETRY_MS = 60_000;

interface Cache {
  key: string;
  at: number;
  data: ParsedWeather;
}

const locKey = (l: WeatherLocation) => `${l.latitude},${l.longitude}`;

/**
 * Weather from Open-Meteo (no key). Never throws to callers: any failure (offline, timeout, bad body,
 * disabled) yields `online: false`, and the UI greys or hides the tile. Refreshes every 15 minutes while a
 * location is set, and once when the location changes.
 */
@Injectable()
export class WeatherService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Weather');
  private cache: Cache | undefined;
  private inflight: { key: string; p: Promise<void> } | undefined;
  private lastAttempt: { key: string; at: number } | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly settings: SystemSettingsService,
    @Optional() @Inject(APP_CONFIG) private readonly config?: AppConfig,
  ) {}

  private get enabled(): boolean {
    return this.config?.weatherEnabled !== false;
  }

  private get baseUrl(): string {
    return (this.config?.weatherBaseUrl ?? OPEN_METEO_URL).replace(/\/+$/, '');
  }

  onModuleInit(): void {
    if (!this.enabled || this.config?.weatherRefreshMs === 0) return;
    this.timer = setInterval(
      () => void this.refreshConfigured(),
      this.config?.weatherRefreshMs ?? WEATHER_REFRESH_MINUTES * 60_000,
    );
    this.timer.unref();
    void this.refreshConfigured();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async refreshConfigured(): Promise<void> {
    try {
      const loc = await this.settings.get('weather_location');
      if (loc) await this.refresh(loc, true);
    } catch (e) {
      this.log.warn(`weather refresh skipped: ${(e as Error).message}`);
    }
  }

  /** The location was changed (or cleared): drop the cache and fetch for the new one. */
  async onLocationChanged(loc: WeatherLocation | null): Promise<void> {
    this.cache = undefined;
    this.lastAttempt = undefined;
    if (loc) await this.refresh(loc, true);
  }

  /** Fetch once for `loc`. Coalesces concurrent calls; never rejects. */
  private refresh(loc: WeatherLocation, force = false): Promise<void> {
    const key = locKey(loc);
    if (this.inflight?.key === key) return this.inflight.p;
    if (!this.enabled) return Promise.resolve();
    const now = Date.now();
    if (!force && this.lastAttempt?.key === key && now - this.lastAttempt.at < WEATHER_RETRY_MS) {
      return Promise.resolve();
    }
    this.lastAttempt = { key, at: now };
    const p = this.fetchOnce(loc, key).finally(() => {
      if (this.inflight?.p === p) this.inflight = undefined;
    });
    this.inflight = { key, p };
    return p;
  }

  private async fetchOnce(loc: WeatherLocation, key: string): Promise<void> {
    const url = new URL(`${this.baseUrl}/v1/forecast`);
    url.searchParams.set('latitude', String(loc.latitude));
    url.searchParams.set('longitude', String(loc.longitude));
    url.searchParams.set(
      'current',
      'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,is_day',
    );
    url.searchParams.set(
      'daily',
      'temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum',
    );
    url.searchParams.set('past_days', '1');
    url.searchParams.set('forecast_days', '2');
    url.searchParams.set('timezone', 'Asia/Karachi');
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS),
        headers: { accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = parseOpenMeteo(await res.json());
      if (!data) throw new Error('unexpected response body');
      this.cache = { key, at: Date.now(), data };
    } catch (e) {
      this.log.warn(`weather fetch failed: ${(e as Error).message}`);
    }
  }

  /** Current weather for the stored location. Never throws. */
  async get(): Promise<WeatherDto> {
    let location: WeatherLocation | null = null;
    try {
      location = await this.settings.get('weather_location');
    } catch (e) {
      this.log.warn(`weather location unreadable: ${(e as Error).message}`);
    }
    if (!location) return this.dto(null, undefined);
    const key = locKey(location);
    if (this.cache && this.cache.key !== key) this.cache = undefined;
    const stale = !this.cache || Date.now() - this.cache.at >= WEATHER_REFRESH_MINUTES * 60_000;
    if (stale && this.enabled) {
      // First look at this location: wait (bounded by the fetch timeout). Later: refresh in the background.
      const p = this.refresh(location);
      if (!this.cache) await p;
    }
    return this.dto(location, this.cache?.key === key ? this.cache : undefined);
  }

  private dto(location: WeatherLocation | null, cache: Cache | undefined): WeatherDto {
    const online = !!cache && Date.now() - cache.at <= WEATHER_STALE_MS;
    const w = online ? cache.data : undefined;
    return {
      configured: location !== null,
      online,
      location,
      updatedAt: cache ? new Date(cache.at).toISOString() : null,
      isDay: w?.isDay ?? null,
      tempC: w?.tempC ?? null,
      feelsC: w?.feelsC ?? null,
      condition: w?.condition ?? null,
      icon: w?.icon ?? null,
      windKmh: w?.windKmh ?? null,
      windDirDeg: w?.windDirDeg ?? null,
      rainChancePct: w?.rainChancePct ?? null,
      today: w?.today ?? null,
      tomorrow: w?.tomorrow ?? null,
      yesterday: w?.yesterday ?? null,
      yesterdayRainMm: w?.yesterdayRainMm ?? null,
    };
  }

  /** Stored location (null when none). */
  location(): Promise<WeatherLocation | null> {
    return this.settings.get('weather_location');
  }

  /** Validate and store the location (audited by SystemSettingsService), then refresh. */
  async setLocation(
    loc: WeatherLocation | null,
    req: AuthedRequest,
  ): Promise<WeatherLocation | null> {
    const saved = await this.settings.set('weather_location', loc, req, 'weather_location_update');
    await this.onLocationChanged(saved);
    return saved;
  }
}
