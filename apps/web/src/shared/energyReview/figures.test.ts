import { describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { isEnergyFigure, readFiguresAgain } from './figures';

/** Where the screens with a held note get their queries from. */
const sources = import.meta.glob<string>(
  [
    '../../features/dashboards/v2/**/*.{ts,tsx}',
    '../../features/diagrams/v2/device/**/*.{ts,tsx}',
    '../../features/trends/**/*.{ts,tsx}',
    '../../features/energy/**/*.{ts,tsx}',
    '../api/*.{ts,tsx}',
    '!**/*.test.*',
  ],
  { query: '?raw', import: 'default', eager: true },
);

/** Queries of those screens whose answer a held reading does not change. */
const NOT_ENERGY = [
  'alarms',
  'd3-alarm-counts',
  'd3-alarm-list',
  'd3-alarms',
  'd3-data-health', // share of readings received
  'd3-system-events',
  'd3-trends', // measurements, not counters
  'data-health',
  'device-range-trend', // measurements
  'device-settings',
  'device-stats', // min, max and average of measurements (demand is kW, not from the counters)
  'events',
  'site-settings',
  'trend-overlay', // measurements
  'trends-v2', // measurements; kWh trends have their own queries
  'v2-demand-stats', // kW
  'weather',
];

/** Keys that are not written out where they are used: lists of devices, readings, the calendar, the sites. */
const NAMED = ['key', 'queryKeys', 'productionCalendarKey', 'sitesKey', 'topologyKey'];

describe('the queries read again before a held note goes (C-1)', () => {
  const used = Object.values(sources).flatMap((code) =>
    [...code.matchAll(/queryKey:\s*(?:\[\s*'([^']+)'|([A-Za-z_]+))/g)].map((m) => ({
      literal: m[1],
      named: m[2],
    })),
  );

  it('knows every query key of those screens: energy (read again) or not', () => {
    expect(used.length).toBeGreaterThan(20);
    // A new query shows up here: add it to FIGURES when it reads energy or cost, else to NOT_ENERGY.
    const unknown = used.filter((u) =>
      u.literal
        ? !isEnergyFigure([u.literal]) && !NOT_ENERGY.includes(u.literal)
        : !NAMED.includes(u.named!),
    );
    expect(unknown).toEqual([]);
  });

  it('reads a demand figure on screen again: it is summed from the same stored minutes (F-2)', async () => {
    const qc = new QueryClient();
    const read = vi.fn(async () => 1);
    const stop = new QueryObserver(qc, {
      queryKey: ['demand', { from: 'a' }],
      queryFn: read,
    }).subscribe(() => undefined);
    await vi.waitFor(() => expect(qc.getQueryData(['demand', { from: 'a' }])).toBe(1));
    await readFiguresAgain(qc);
    expect(read).toHaveBeenCalledTimes(2);
    stop();
  });

  it('reads cost figures again, not the tariff', () => {
    expect(isEnergyFigure(['cost', ['n1']])).toBe(true);
    expect(isEnergyFigure(['cost', 'tariff'])).toBe(false);
  });
});
