import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromFeedersNote } from '@qtech-ems/contracts';
import { useEnergyReport, type RunParams } from './useEnergyReport';

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
const DAY = 86_400_000;
const FROM = Date.parse('2026-11-01T00:00:00+05:00');
const stops = 'Main was retired on 10 Nov 00:00; nothing is counted for it after that.';

const gone = (out: string) => (out === 'both' ? ['Main', 'A0'] : [out]);

/** Site: Main (Total), area Alpha with A1. Main is retired on the date given. */
function stub(retiredAt: string, out: 'Main' | 'A0' | 'both' = 'Main') {
  const node = (id: string, parentId: string | null, kind: string, more = {}) => ({
    id,
    parentId,
    kind,
    name: id,
    deviceId: null,
    isTotal: false,
    ...more,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://x');
      const p = u.pathname;
      if (p.endsWith('/sites')) return json([{ id: 's1', name: 'Plant' }]);
      if (p.endsWith('/hierarchy'))
        return json({
          siteId: 's1',
          revision: 1,
          nodes: [
            node('site', null, 'site'),
            node('Main', 'site', 'meter', { deviceId: 'main', isTotal: true }),
            node('Alpha', 'site', 'area'),
            node('A1', 'Alpha', 'meter', { deviceId: 'a1' }),
            ...(out !== 'Main'
              ? [node('A0', 'Alpha', 'meter', { deviceId: 'a0', isTotal: true })]
              : []),
          ],
          unassigned: [],
          retired: gone(out).map((id) => ({
            id: id.toLowerCase(),
            name: id,
            enabled: false,
            nodeId: id,
            retiredAt,
          })),
        });
      if (p.endsWith('/energy/average'))
        return json({ unit: 'day', dataUnits: 3, periodUnits: 30, estimatedMinutes: 0 });
      if (p.endsWith('/energy/nodes'))
        return json({
          siteId: 's1',
          tagKey: 'e_act_del',
          grain: 'day',
          from: '',
          to: '',
          unit: 'kWh',
          nodes: [],
          unassigned: [],
          warnings: gone(out).map((n) => stops.replace('Main', n)),
          devices: ['main', 'a1'].map((deviceId) => ({
            deviceId,
            ...(deviceId === 'main' ? { countedUntil: retiredAt } : {}),
            tagKey: 'e_act_del',
            unit: 'Wh',
            series: [],
            total: null,
            complete: true,
          })),
        });
      return json({});
    }),
  );
}

async function report(retiredAt: string, selection: string[] = [], out?: 'A0' | 'both') {
  stub(retiredAt, out);
  const run: RunParams = {
    id: 1,
    now: Date.parse('2026-12-05T12:00:00+05:00'),
    selection,
    preset: 'custom',
    from: FROM,
    to: FROM + 30 * DAY,
    rollup: 'day',
    generatedBy: 'T',
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { result } = renderHook(() => useEnergyReport(run), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.state).toBe('ready'));
  if (result.current.state !== 'ready') throw new Error('not ready');
  return result.current.doc;
}

afterEach(() => vi.unstubAllGlobals());

describe('Energy Usage report on screen with a lost incomer (F-11)', () => {
  it('a period over the date reads the incomer, as the server report does: no "from feeders"', async () => {
    const doc = await report('2026-11-10T00:00:00+05:00');
    expect(doc.sources.map((s) => [s.mode, s.meterCount])).toEqual([['total', 1]]);
    expect(doc.sources[0]!.label).toBe('Site total (Main)');
    expect(doc.notes).toContain(stops);
    expect(doc.notes).not.toContain(fromFeedersNote('site'));
  });

  it('the days after the date are not called days with no data', async () => {
    const doc = await report('2026-11-10T00:00:00+05:00');
    // nine days up to the date have no reading in this stub
    expect(doc.sources[0]!.missingBuckets).toBe(9);
  });

  it('a period after the date reads the feeders and says so', async () => {
    const doc = await report('2026-10-10T00:00:00+05:00');
    expect(doc.sources.map((s) => s.meterCount)).toEqual([1]);
    expect(doc.sources[0]!.label).toBe('Site total (sum of 1 meters)');
    expect(doc.notes.filter((n) => n === fromFeedersNote('site'))).toHaveLength(1);
  });

  it('a site report does not name an area meter the site total does not use', async () => {
    const line = stops.replace('Main', 'A0');
    const site = await report('2026-11-10T00:00:00+05:00', [], 'A0');
    expect(site.notes).not.toContain(line);
    const area = await report('2026-11-10T00:00:00+05:00', ['Alpha'], 'A0');
    expect(area.notes).toContain(line);
  });

  it('main and area meter retired inside the period: the site report names the main one only', async () => {
    const doc = await report('2026-11-10T00:00:00+05:00', [], 'both');
    expect(doc.notes).toContain(stops);
    expect(doc.notes).not.toContain(stops.replace('Main', 'A0'));
  });

  it('a report on an area below the lost meter does not name it', async () => {
    const doc = await report('2026-11-10T00:00:00+05:00', ['Alpha']);
    expect(doc.notes).not.toContain(stops);
  });
});
