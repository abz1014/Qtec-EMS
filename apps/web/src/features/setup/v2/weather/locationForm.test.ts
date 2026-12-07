import { describe, expect, it } from 'vitest';
import { EXAMPLE_LAHORE, toLocationForm, validateLocation } from './locationForm';

describe('weather location form', () => {
  it('accepts the Lahore example', () => {
    const v = validateLocation(EXAMPLE_LAHORE);
    expect(v.location).toEqual({ name: 'Lahore', latitude: 31.5204, longitude: 74.3587 });
  });
  it('blank form is the cleared state', () => {
    const v = validateLocation(toLocationForm(null));
    expect(v.blank).toBe(true);
    expect(v.location).toBeNull();
  });
  it('flags out-of-range and missing values', () => {
    const v = validateLocation({ name: ' ', latitude: '95', longitude: '' });
    expect(v.errors.name).toBeDefined();
    expect(v.errors.latitude).toMatch(/between -90 and 90/);
    expect(v.errors.longitude).toMatch(/Enter the longitude/);
    expect(v.location).toBeNull();
  });
});
