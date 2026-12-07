import type { WeatherDto, WeatherIcon } from '@qtech-ems/contracts';

const CARDINALS = [
  'North',
  'North-east',
  'East',
  'South-east',
  'South',
  'South-west',
  'West',
  'North-west',
];
/** Compass name of a bearing in degrees (wind direction is where it blows from). */
export const cardinal = (deg: number): string =>
  CARDINALS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;

/** Whole minutes since an ISO time, never negative. */
export const minutesAgo = (iso: string | null, now: number): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : Math.max(0, Math.round((now - t) / 60_000));
};

/** "Updated 4 min ago", "Updated 2 h ago", "Updated 3 d ago". */
export function updatedText(min: number | null): string {
  if (min === null) return '';
  if (min < 60) return `Updated ${min} min ago`;
  if (min < 48 * 60) return `Updated ${Math.round(min / 60)} h ago`;
  return `Updated ${Math.round(min / 1440)} d ago`;
}

/** Tomorrow's high against today's; null when either is unknown. */
export const tomorrowTrend = (w: WeatherDto): 'warm' | 'cool' | null =>
  w.today && w.tomorrow ? (w.tomorrow.highC > w.today.highC ? 'warm' : 'cool') : null;

/** The mockup's three glyph families; the other conditions use the cloud with extras. */
export type Glyph = 'sun' | 'partly' | 'cloud' | 'fog' | 'rain' | 'snow' | 'thunder';
export const GLYPH: Record<WeatherIcon, Glyph> = {
  clear: 'sun',
  partly_cloudy: 'partly',
  cloudy: 'cloud',
  fog: 'fog',
  drizzle: 'rain',
  rain: 'rain',
  snow: 'snow',
  thunder: 'thunder',
};

export const whole = (v: number | null | undefined): string =>
  v === null || v === undefined ? '—' : String(Math.round(v));

/** The tile has numbers to show: online and reporting a temperature. */
export const hasReading = (w: WeatherDto | undefined | null): w is WeatherDto =>
  !!w && w.online && w.tempC !== null;
