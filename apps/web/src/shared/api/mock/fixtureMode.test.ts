import { afterEach, describe, expect, it } from 'vitest';
import { isFixtureMode } from './fixtureMode';

afterEach(() => sessionStorage.clear());

describe('isFixtureMode', () => {
  it('is off by default and for unknown values', () => {
    expect(isFixtureMode('', true)).toBe(false);
    expect(isFixtureMode('?fixture=other', true)).toBe(false);
  });
  it('turns on with ?fixture=mockup and is remembered for the tab', () => {
    expect(isFixtureMode('?fixture=mockup', true)).toBe(true);
    expect(sessionStorage.getItem('ems.fixture')).toBe('mockup');
    expect(isFixtureMode('', true)).toBe(true);
  });
  it('?fixture=off clears it', () => {
    isFixtureMode('?fixture=mockup', true);
    expect(isFixtureMode('?fixture=off', true)).toBe(false);
    expect(isFixtureMode('', true)).toBe(false);
  });
  it('is never on outside a mock build', () => {
    expect(isFixtureMode('?fixture=mockup', false)).toBe(false);
    expect(sessionStorage.getItem('ems.fixture')).toBeNull();
  });
});
