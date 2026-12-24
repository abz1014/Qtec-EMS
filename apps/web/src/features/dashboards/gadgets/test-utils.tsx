import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import {
  DEFAULT_CALENDAR_RULE,
  parseDashboardDoc,
  rebucketToProductionDays,
  type GadgetDoc,
} from '@qtech-ems/contracts';
import './builtin';
import { Gadget } from './Gadget';

/** Wed 2 Dec 2026 16:25 in Asia/Karachi. */
export const NOW = Date.parse('2026-12-02T11:25:00Z');

type Handler = (u: URL) => unknown;
export type Routes = Record<string, Handler>;

const jsonResponse = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

/** Routes fetch by API path (after /api/v1). A handler may return a Response to force a status. */
export function stubApi(routes: Routes) {
  const calls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      calls.push(u);
      const path = u.pathname.replace(/^\/api\/v1/, '');
      const h = routes[path];
      if (!h) return jsonResponse({ statusCode: 404, error: 'Not Found', message: path }, 404);
      const r = h(u);
      return r instanceof Response ? r : jsonResponse(r);
    }),
  );
  return calls;
}

export function gadgetDoc(over: Partial<GadgetDoc> & Pick<GadgetDoc, 'type'>): GadgetDoc {
  return parseDashboardDoc({
    id: 'd',
    name: 'T',
    schemaVersion: 1,
    gadgets: [{ id: 'g', title: 'Gadget', span: 6, ...over }],
  }).gadgets[0]!;
}

export function renderGadget(gadget: GadgetDoc, now = NOW) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Gadget gadget={gadget} now={now} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

export const device = (id: string, name: string, enabled = true) => ({
  id,
  name,
  template: 't',
  unit_id: 1,
  connection: 'c',
  enabled,
});

/** Energy response for the requested devices; `hourly(ts, deviceId)` returns Wh or null per bucket start. */
export function energyResponse(
  u: URL,
  fn: (ts: number, deviceId: string) => number | null,
  skip: string[] = [],
) {
  const from = Date.parse(u.searchParams.get('from')!);
  const to = Date.parse(u.searchParams.get('to')!);
  const grain = u.searchParams.get('grain');
  // like the server: production days are summed from the hours, totals stay those of the hours
  const production = u.searchParams.get('dayCut') === 'production';
  const step = grain === 'hour' || production ? 3_600_000 : 86_400_000;
  const base = {
    grain,
    from: u.searchParams.get('from'),
    to: u.searchParams.get('to'),
    tags: u.searchParams
      .getAll('deviceId')
      .filter((id) => !skip.includes(id))
      .map((id) => ({
        deviceId: id,
        tagKey: u.searchParams.get('tagKey'),
        unit: 'Wh',
        series: Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => from + i * step)
          .filter((t) => t <= NOW)
          .map((t) => {
            const wh = fn(t, id);
            return {
              ts: new Date(t).toISOString(),
              energy: wh === null ? null : String(wh),
              nOk: 30,
              nGap: 0,
              nReset: 0,
              minutes: 60,
              expectedMinutes: 60,
              complete: t + step <= NOW,
            };
          }),
      })),
  };
  // GET /energy/nodes (device-only): the same buckets, each device with its total
  return {
    ...base,
    unit: 'kWh',
    nodes: [],
    unassigned: [],
    warnings: [],
    devices: base.tags.map((t) => {
      const vals = t.series.filter((b) => b.energy !== null);
      return {
        ...t,
        total: vals.length ? vals.reduce((a, b) => a + Number(b.energy) / 1000, 0) : null,
        complete: t.series.every((b) => b.complete),
        ...(production
          ? {
              series: rebucketToProductionDays(t.series, {
                rules: [DEFAULT_CALENDAR_RULE],
                timeZone: 'Asia/Karachi',
              }),
            }
          : {}),
      };
    }),
  };
}
