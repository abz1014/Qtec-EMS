import { afterEach, describe, expect, it } from 'vitest';
import { isV2Path, tabOfPath, UI_V2, uiOverride } from './uiFlags';

afterEach(() => sessionStorage.clear());

describe('uiFlags', () => {
  it('ships every tab with a legacy screen on v1 (the redesign is opt-in)', () => {
    for (const [tab, on] of Object.entries(UI_V2)) expect(on, tab).toBe(tab === 'whats-new');
    expect(isV2Path('/dashboards', '')).toBe(false);
    expect(isV2Path('/trends/energy', '')).toBe(false);
  });

  it('maps paths to their activity', () => {
    expect(tabOfPath('/dashboards/plant-energy/summary')).toBe('dashboards');
    expect(tabOfPath('/diagrams/device/m1')).toBe('diagrams');
    expect(tabOfPath('/meters/m1')).toBe('diagrams');
    expect(tabOfPath('/account')).toBe('setup');
    expect(tabOfPath('/login')).toBeNull();
  });

  it('?ui=v2 switches every tab and is remembered for the session', () => {
    expect(uiOverride('?ui=v2')).toBe('v2');
    expect(isV2Path('/alarms/active', '')).toBe(true);
    expect(isV2Path('/setup/users', '?x=1')).toBe(true);
    expect(uiOverride('?ui=v1')).toBe('v1');
    expect(isV2Path('/alarms/active', '')).toBe(false);
    expect(uiOverride('?ui=reset')).toBeNull();
  });

  it('login and unknown pages never use the redesign shell', () => {
    uiOverride('?ui=v2');
    expect(isV2Path('/login', '')).toBe(false);
    expect(isV2Path('/nope', '')).toBe(false);
  });
});
