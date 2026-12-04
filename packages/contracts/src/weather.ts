/**
 * Site weather (Open-Meteo, free, no key). The API fetches every 15 minutes for the site location stored under
 * the system setting key `weather_location`; offline hides or greys the tile and the one-line temperature.
 */
import { z } from "zod";

export const WEATHER_REFRESH_MINUTES = 15;

export const WeatherLocationSchema = /* @__PURE__ */ z.object({
  /** Display name, e.g. a city. */
  name: /* @__PURE__ */ z.string().trim().min(1).max(120),
  latitude: /* @__PURE__ */ z.number().finite().min(-90).max(90),
  longitude: /* @__PURE__ */ z.number().finite().min(-180).max(180),
});
export type WeatherLocation = z.infer<typeof WeatherLocationSchema>;

export const WEATHER_ICONS = [
  "clear",
  "partly_cloudy",
  "cloudy",
  "fog",
  "drizzle",
  "rain",
  "snow",
  "thunder",
] as const;
export type WeatherIcon = (typeof WEATHER_ICONS)[number];

export interface WeatherDayRange {
  highC: number;
  lowC: number;
}

/** GET /api/v1/weather. `online: false` = the last fetch failed and no usable cache remains. */
export interface WeatherDto {
  /** A location is set in Setup. */
  configured: boolean;
  online: boolean;
  location: WeatherLocation | null;
  /** ISO time of the last successful fetch. */
  updatedAt: string | null;
  /** Local time of the site (drives the sky/night background). */
  isDay: boolean | null;
  tempC: number | null;
  feelsC: number | null;
  condition: string | null;
  icon: WeatherIcon | null;
  windKmh: number | null;
  windDirDeg: number | null;
  rainChancePct: number | null;
  today: WeatherDayRange | null;
  tomorrow: WeatherDayRange | null;
  yesterday: WeatherDayRange | null;
  yesterdayRainMm: number | null;
}
