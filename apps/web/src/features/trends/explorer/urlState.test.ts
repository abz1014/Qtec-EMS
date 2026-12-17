import { describe, expect, it } from 'vitest';
import { buildExplorerSearch, parseExplorerUrl, pathForPreset } from './urlState';

const FROM = Date.UTC(2026, 11, 3, 7, 36);
const TO = Date.UTC(2026, 11, 3, 9, 36);

describe('URL state round trip', () => {
  it('writes and reads back selection, preset, parameters and range', () => {
    const q = buildExplorerSearch(
      {
        sel: ['n-m02', 'unassigned:m9'],
        preset: 'v-ln',
        tags: ['v_an', 'v_bn', '~v_unbalance'],
        range: 'last_7d',
        win: null,
        mark: null,
        band: null,
        showRetired: true,
        doc: null,
      },
      new URLSearchParams(),
      null,
    );
    const back = parseExplorerUrl('/trends/new', q);
    expect(back).toMatchObject({
      sel: ['n-m02', 'unassigned:m9'],
      preset: 'v-ln',
      tags: ['v_an', 'v_bn', '~v_unbalance'],
      range: 'last_7d',
      win: null,
      showRetired: true,
    });
  });
  it('a window keeps from, to, setpoint and band', () => {
    const q = buildExplorerSearch(
      {
        sel: [],
        preset: null,
        tags: null,
        range: 'window',
        win: { from: FROM, to: TO },
        mark: 253,
        band: { from: FROM + 1000, to: TO - 1000 },
        showRetired: false,
        doc: null,
      },
      new URLSearchParams(),
      null,
    );
    const back = parseExplorerUrl('/trends/new', q);
    expect(back.range).toBe('window');
    expect(back.win).toEqual({ from: FROM, to: TO });
    expect(back.mark).toBe(253);
    expect(back.band).toEqual({ from: FROM + 1000, to: TO - 1000 });
  });
  it('leaving the window drops from, to, mark and band from the URL', () => {
    const q = buildExplorerSearch(
      {
        sel: [],
        preset: null,
        tags: null,
        range: 'last_24h',
        win: { from: FROM, to: TO },
        mark: 5,
        band: null,
        showRetired: false,
        doc: null,
      },
      new URLSearchParams('from=1&to=2&mark=3&ui=v2'),
    );
    expect(q.toString()).toBe('ui=v2');
  });
  it('default state writes nothing, and a route preset is not repeated', () => {
    const base = {
      sel: [],
      tags: null,
      range: 'last_24h' as const,
      win: null,
      mark: null,
      band: null,
      showRetired: false,
      doc: null,
    };
    expect(
      buildExplorerSearch(
        { ...base, preset: 'site-load' },
        new URLSearchParams(),
        'site-load',
      ).toString(),
    ).toBe('');
    expect(
      buildExplorerSearch({ ...base, preset: 'site-load' }, new URLSearchParams(), null).toString(),
    ).toBe('p=site-load');
  });
  it('unknown keys of the base query are kept', () => {
    const q = buildExplorerSearch(
      {
        sel: ['a'],
        preset: null,
        tags: null,
        range: 'today',
        win: null,
        mark: null,
        band: null,
        showRetired: false,
        doc: null,
      },
      new URLSearchParams('ui=v2&fixture=mockup'),
    );
    expect(q.get('ui')).toBe('v2');
    expect(q.get('fixture')).toBe('mockup');
    expect(q.get('n')).toBe('a');
    expect(q.get('r')).toBe('today');
  });
});

describe('routes', () => {
  it('each site preset route opens on its preset; /trends/new has none', () => {
    expect(parseExplorerUrl('/trends/site-load', '').preset).toBe('site-load');
    expect(parseExplorerUrl('/trends/demand-mdi', '').preset).toBe('demand-mdi');
    expect(parseExplorerUrl('/trends/energy-meter', '').preset).toBe('energy-meter');
    expect(parseExplorerUrl('/trends/new', '').preset).toBeNull();
  });
  it('Energy by Meter: 24 hours is written to the link (its default is 7 days) and survives a reload', () => {
    const st = (range: 'last_24h' | 'last_7d') => ({
      sel: [],
      preset: 'energy-meter',
      tags: null,
      range,
      win: null,
      mark: null,
      band: null,
      showRetired: false,
      doc: null,
    });
    const day = buildExplorerSearch(st('last_24h'), new URLSearchParams(), 'energy-meter');
    expect(day.get('r')).toBe('last_24h');
    expect(parseExplorerUrl('/trends/energy-meter', day.toString()).range).toBe('last_24h');
    const week = buildExplorerSearch(st('last_7d'), new URLSearchParams(), 'energy-meter');
    expect(week.has('r')).toBe(false);
    expect(parseExplorerUrl('/trends/energy-meter', week.toString()).range).toBe('last_7d');
  });
  it('Energy by Meter opens on 7 days; a named range wins', () => {
    expect(parseExplorerUrl('/trends/energy-meter', '').range).toBe('last_7d');
    expect(parseExplorerUrl('/trends/energy-meter', 'r=today').range).toBe('today');
    expect(parseExplorerUrl('/trends/site-load', '').range).toBe('last_24h');
  });
  it('the query preset wins over the route and a junk one is ignored', () => {
    expect(parseExplorerUrl('/trends/site-load', 'p=demand-mdi').preset).toBe('demand-mdi');
    expect(parseExplorerUrl('/trends/site-load', 'p=nope').preset).toBe('site-load');
  });
  it('a preset has its own path only on the site', () => {
    expect(pathForPreset('demand-mdi')).toBe('/trends/demand-mdi');
    expect(pathForPreset('load')).toBe('/trends/new');
    expect(pathForPreset(null)).toBe('/trends/new');
  });
});

describe('deep links keep working', () => {
  it('alarm window ?from&to&mark&start&end', () => {
    const s = parseExplorerUrl(
      '/trends/new',
      `from=${FROM}&to=${TO}&mark=253&start=${FROM + 1_800_000}&end=${TO - 1_800_000}`,
    );
    expect(s.range).toBe('window');
    expect(s.win).toEqual({ from: FROM, to: TO });
    expect(s.mark).toBe(253);
    expect(s.band).toEqual({ from: FROM + 1_800_000, to: TO - 1_800_000 });
  });
  it('legacy /trends/power: meters, qty and a +/- 1 h window around at', () => {
    const at = Date.UTC(2026, 11, 3, 8, 0);
    const s = parseExplorerUrl(
      '/trends/new',
      `meters=m02%2Cm04&qty=v&at=${new Date(at).toISOString()}`,
    );
    expect(s.legacyMeters).toEqual(['m02', 'm04']);
    expect(s.tags).toEqual(['v_ln_avg']);
    expect(s.range).toBe('window');
    expect(s.win).toEqual({ from: at - 3_600_000, to: at + 3_600_000 });
  });
  it('legacy ISO from/to', () => {
    const s = parseExplorerUrl(
      '/trends/new',
      `meters=m02&from=${new Date(FROM).toISOString()}&to=${new Date(TO).toISOString()}`,
    );
    expect(s.win).toEqual({ from: FROM, to: TO });
  });
  it('junk is ignored, never thrown', () => {
    const s = parseExplorerUrl(
      '/trends/new',
      'from=abc&to=1&mark=%3Cimg%3E&qty=zzz&at=nope&r=forever&t=a%20b,v_an&n=&p=x',
    );
    expect(s.range).toBe('last_24h');
    expect(s.win).toBeNull();
    expect(s.mark).toBeNull();
    expect(s.tags).toEqual(['v_an']);
    expect(s.sel).toEqual([]);
    expect(s.notes.length).toBeGreaterThan(0);
  });
  it('r=window without a usable window falls back to 24 h', () => {
    expect(parseExplorerUrl('/trends/new', 'r=window').range).toBe('last_24h');
  });
  it('legacy energy link on the energy route: preset and custom dates become the range', () => {
    expect(
      parseExplorerUrl('/trends/energy-meter', 'meters=m02&metric=e_act_del&preset=7d').range,
    ).toBe('last_7d');
    const c = parseExplorerUrl(
      '/trends/energy-meter',
      'preset=custom&from=2026-11-24&to=2026-11-26',
    );
    expect(c.range).toBe('window');
    expect(c.legacyMeters).toEqual([]);
  });
});
