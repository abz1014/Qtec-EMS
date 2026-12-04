import type { WeatherDayRange, WeatherIcon } from '@qtech-ems/contracts';

/** WMO weather interpretation code (Open-Meteo `weather_code`) to the contract icon and an English label. */
export function describeWmo(code: number): { icon: WeatherIcon; condition: string } {
  if (code === 0) return { icon: 'clear', condition: 'Clear' };
  if (code === 1) return { icon: 'clear', condition: 'Mainly clear' };
  if (code === 2) return { icon: 'partly_cloudy', condition: 'Partly cloudy' };
  if (code === 3) return { icon: 'cloudy', condition: 'Overcast' };
  if (code === 45 || code === 48) return { icon: 'fog', condition: 'Fog' };
  if (code >= 51 && code <= 57) return { icon: 'drizzle', condition: 'Drizzle' };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) {
    return { icon: 'rain', condition: code >= 80 ? 'Rain showers' : 'Rain' };
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { icon: 'snow', condition: 'Snow' };
  }
  if (code >= 95 && code <= 99) return { icon: 'thunder', condition: 'Thunderstorm' };
  return { icon: 'cloudy', condition: 'Cloudy' };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const at = (a: unknown, i: number): number | null => (Array.isArray(a) ? num(a[i]) : null);

export interface ParsedWeather {
  isDay: boolean | null;
  tempC: number;
  feelsC: number | null;
  condition: string;
  icon: WeatherIcon;
  windKmh: number | null;
  windDirDeg: number | null;
  rainChancePct: number | null;
  today: WeatherDayRange | null;
  tomorrow: WeatherDayRange | null;
  yesterday: WeatherDayRange | null;
  yesterdayRainMm: number | null;
}

const range = (max: unknown, min: unknown, i: number): WeatherDayRange | null => {
  const highC = at(max, i);
  const lowC = at(min, i);
  return highC === null || lowC === null ? null : { highC, lowC };
};

/**
 * Open-Meteo forecast JSON (`past_days=1&forecast_days=2`: daily index 0 = yesterday, 1 = today, 2 = tomorrow)
 * to the weather fields. Returns null when the body does not carry a usable current temperature.
 */
export function parseOpenMeteo(body: unknown): ParsedWeather | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as { current?: Record<string, unknown>; daily?: Record<string, unknown> };
  const cur = b.current;
  const tempC = num(cur?.temperature_2m);
  if (!cur || tempC === null) return null;
  const code = num(cur.weather_code);
  const { icon, condition } = code === null ? describeWmo(-1) : describeWmo(code);
  const d = b.daily ?? {};
  const isDay = num(cur.is_day);
  return {
    isDay: isDay === null ? null : isDay === 1,
    tempC,
    feelsC: num(cur.apparent_temperature),
    condition,
    icon,
    windKmh: num(cur.wind_speed_10m),
    windDirDeg: num(cur.wind_direction_10m),
    rainChancePct: at(d.precipitation_probability_max, 1),
    today: range(d.temperature_2m_max, d.temperature_2m_min, 1),
    tomorrow: range(d.temperature_2m_max, d.temperature_2m_min, 2),
    yesterday: range(d.temperature_2m_max, d.temperature_2m_min, 0),
    yesterdayRainMm: at(d.precipitation_sum, 0),
  };
}
