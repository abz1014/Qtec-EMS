import { afterEach, describe, expect, it } from 'vitest';
import {
  isV2Path,
  rememberTabPath,
  rememberedTabPath,
  tabOfPath,
  UI_V2,
  uiOverride,
} from './uiFlags';

afterEach(() => sessionStorage.clear());

describe('uiFlags', () => {
  it('ships every tab on the redesign (cutover), and ?ui=v1 / ?ui=reset still work', () => {
    for (const [tab, on] of Object.entries(UI_V2)) expect(on, tab).toBe(true);
    expect(isV2Path('/dashboards', '')).toBe(true);
    expect(isV2Path('/trends/energy', '')).toBe(true);
    expect(uiOverride('?ui=v1')).toBe('v1');
    expect(isV2Path('/dashboards', '')).toBe(false);
    expect(uiOverride('?ui=reset')).toBeNull();
    expect(isV2Path('/dashboards', '')).toBe(true);
  });

  it('maps paths to their activity', () => {
    expect(tabOfPath('/dashboards/plant-energy/summary')).toBe('dashboards');
    expect(tabOfPath('/__fidelity/kit-01')).toBe('dashboards');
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

  it('Reports has no legacy screen: ?ui=v1 does not switch it, Saved Reports still switches', () => {
    expect(uiOverride('?ui=v1')).toBe('v1');
    expect(isV2Path('/reports', '')).toBe(true);
    expect(isV2Path('/reports/energy-usage', '?ui=v1')).toBe(true);
    expect(isV2Path('/saved-reports', '')).toBe(false);
  });

  it('login and unknown pages never use the redesign shell', () => {
    uiOverride('?ui=v2');
    expect(isV2Path('/login', '')).toBe(false);
    expect(isV2Path('/nope', '')).toBe(false);
  });
});

describe('tab memory', () => {
  it('keeps the setup audit, tariff and weather pages (they render in v1 too)', () => {
    for (const p of ['/setup/audit', '/setup/tariff', '/setup/weather', '/setup/kpi-inputs']) {
      rememberTabPath('setup', p);
      expect(rememberedTabPath('setup', '')).toBe(p);
    }
  });

  it('forgets redesign-only pages once v2 is off, and on ?ui=v1 / ?ui=reset', () => {
    uiOverride('?ui=v2');
    rememberTabPath('trends', '/trends/site-load?ui=v2');
    expect(rememberedTabPath('trends', '')).toBe('/trends/site-load');
    uiOverride('?ui=v1');
    expect(rememberedTabPath('trends', '')).toBeNull();

    uiOverride('?ui=v2');
    rememberTabPath('alarms', '/alarms/priority');
    rememberTabPath('reports', '/reports/energy-usage');
    uiOverride('?ui=reset');
    expect(rememberedTabPath('alarms', '')).toBeNull();
    expect(rememberedTabPath('reports', '')).toBeNull();
  });

  it('keeps legacy pages and drops redesign-only ones when the redesign is off (?ui=v1)', () => {
    uiOverride('?ui=v1');
    rememberTabPath('trends', '/trends/energy');
    expect(rememberedTabPath('trends', '')).toBe('/trends/energy');
    rememberTabPath('trends', '/trends/site-load');
    expect(rememberedTabPath('trends', '')).toBeNull();
  });

  it('keeps the remembered report page under ?ui=v1', () => {
    uiOverride('?ui=v1');
    rememberTabPath('reports', '/reports/energy-usage');
    expect(rememberedTabPath('reports', '')).toBe('/reports/energy-usage');
  });
});
