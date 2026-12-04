import { WeatherLocationSchema, type WeatherLocation } from '@qtech-ems/contracts';

export interface LocationForm {
  name: string;
  latitude: string;
  longitude: string;
}

/** Example helper for demos: Lahore. */
export const EXAMPLE_LAHORE: LocationForm = {
  name: 'Lahore',
  latitude: '31.5204',
  longitude: '74.3587',
};

export const toLocationForm = (l: WeatherLocation | null): LocationForm =>
  l
    ? { name: l.name, latitude: String(l.latitude), longitude: String(l.longitude) }
    : { name: '', latitude: '', longitude: '' };

export interface LocationValidation {
  location: WeatherLocation | null;
  errors: Partial<Record<keyof LocationForm, string>>;
  blank: boolean;
}

function num(text: string, lo: number, hi: number, what: string): { v?: number; error?: string } {
  const t = text.trim();
  if (t === '') return { error: `Enter the ${what}` };
  const n = Number(t);
  if (!Number.isFinite(n)) return { error: 'Enter a number' };
  if (n < lo || n > hi) return { error: `Must be between ${lo} and ${hi}` };
  return { v: n };
}

export function validateLocation(f: LocationForm): LocationValidation {
  const blank = !f.name.trim() && !f.latitude.trim() && !f.longitude.trim();
  const errors: LocationValidation['errors'] = {};
  if (!f.name.trim()) errors.name = 'Enter a place name';
  else if (f.name.trim().length > 120) errors.name = 'At most 120 characters';
  const la = num(f.latitude, -90, 90, 'latitude');
  const lo = num(f.longitude, -180, 180, 'longitude');
  if (la.error) errors.latitude = la.error;
  if (lo.error) errors.longitude = lo.error;
  if (Object.keys(errors).length) return { location: null, errors, blank };
  const parsed = WeatherLocationSchema.safeParse({
    name: f.name,
    latitude: la.v,
    longitude: lo.v,
  });
  return { location: parsed.success ? parsed.data : null, errors, blank };
}
