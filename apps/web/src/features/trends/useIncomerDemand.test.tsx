import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTrendSeriesParam, type HierarchyResponse } from '@qtech-ems/contracts';
import { stubApi } from '@/features/dashboards/gadgets/test-utils';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { useIncomerDemand } from './useIncomerDemand';

const H = 3_600_000;
// half past an hour, so one hour bucket holds the date
const bucket = Date.parse('2026-12-02T05:00:00Z');
const since = bucket + H / 2;

interface Read {
  ts: number;
  avg?: number;
  max: number | null;
  nGood?: number;
}
const wire = (p: Read) => ({
  ts: new Date(p.ts).toISOString(),
  avg: p.avg ?? p.max,
  min: p.max,
  max: p.max,
  nGood: p.nGood ?? 60,
});

/** The incomer `d-main` retired at `since`; `two` adds a second area with its own running incomer `d-m2`. */
function hierarchy(two: boolean): HierarchyResponse {
  const h = testHierarchy();
  const retired = [
    {
      id: 'd-main',
      name: 'Main',
      enabled: false,
      nodeId: 'main',
      retiredAt: new Date(since).toISOString(),
    },
  ];
  if (!two) return { ...h, retired };
  const n = (id: string, parentId: string, kind: string, deviceId: string | null = null) => ({
    ...h.nodes[0]!,
    id,
    parentId,
    kind: kind as 'meter',
    name: id,
    deviceId,
    isTotal: id.startsWith('main'),
    path: `/${id}/`,
  });
  return {
    ...h,
    retired,
    nodes: [
      h.nodes[0]!,
      n('t1', 's', 'transformer'),
      n('main', 't1', 'meter', 'd-main'),
      n('f1', 't1', 'meter', 'd1'),
      n('t2', 's', 'transformer'),
      n('main2', 't2', 'meter', 'd-m2'),
    ],
  };
}

/** `coarse`: the hour read, `fine`: the read of the cut hour; points by meter. A null `fine` fails. */
function read(two: boolean, coarse: Record<string, Read[]>, fine: Record<string, Read[]> | null) {
  const calls = stubApi({
    '/trends': (u) => {
      const isFine =
        Date.parse(u.searchParams.get('to')!) - Date.parse(u.searchParams.get('from')!) < H;
      if (isFine && !fine) return new Response('{"message":"no"}', { status: 500 });
      return {
        resolution: isFine ? '1m' : '1h',
        from: '',
        to: '',
        series: parseTrendSeriesParam(u.searchParams.get('series')!)!.map((s) => ({
          source: s.source,
          tagKey: s.tagKey,
          unit: 'kW',
          points: ((isFine ? fine! : coarse)[s.source.id] ?? []).map(wire),
        })),
      };
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const index = indexHierarchy(hierarchy(two));
  const hook = renderHook(() => useIncomerDemand(index, 's', bucket - 5 * H, bucket + 5 * H), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { calls, ...hook };
}

const points = (r: ReturnType<typeof read>) =>
  r.result.current?.data?.series[0]?.points.map((p) => [Date.parse(p.ts), p.max]);
const settled = async (r: ReturnType<typeof read>) => {
  await waitFor(() => expect(r.calls.length).toBe(2));
  await waitFor(() => expect(r.result.current?.isLoading).toBe(false));
};

afterEach(() => vi.unstubAllGlobals());

describe('the maximum demand of a trend with an incomer retired inside the period (F-11)', () => {
  // the hour holding the date carries a 999 from after it, and the hour after it is answered too
  const coarse = [
    { ts: bucket - H, max: 120 },
    { ts: bucket, max: 999 },
    { ts: bucket + H, max: 777 },
  ];

  it('drops the cut hour when nothing was read in it before the date, and every later hour', async () => {
    const r = read(false, { 'd-main': coarse }, { 'd-main': [] });
    await settled(r);
    expect(points(r)).toEqual([[bucket - H, 120]]);
  });

  it('takes the cut hour from its minutes: highest reading, average weighted by good readings', async () => {
    const r = read(
      false,
      { 'd-main': coarse },
      {
        'd-main': [
          { ts: bucket, avg: 10, max: 15, nGood: 1 },
          { ts: bucket + 60_000, avg: 40, max: 45, nGood: 3 },
        ],
      },
    );
    await settled(r);
    expect(points(r)).toEqual([
      [bucket - H, 120],
      [bucket, 45],
    ]);
    expect(r.result.current!.data!.series[0]!.points[1]).toMatchObject({ avg: 32.5, nGood: 4 });
  });

  it('asks for the cut hour with room for every minute of a day', async () => {
    const r = read(false, { 'd-main': coarse }, { 'd-main': [] });
    await settled(r);
    const fine = r.calls.find((u) => Date.parse(u.searchParams.get('from')!) === bucket)!;
    expect(fine.searchParams.get('to')).toBe(new Date(since).toISOString());
    expect(fine.searchParams.get('maxPoints')).toBe('1500');
  });

  it('is in error when the read of the cut hour fails', async () => {
    const r = read(false, { 'd-main': coarse }, null);
    await waitFor(() => expect(r.result.current?.isError).toBe(true));
  });

  it('gives no sum where one of two meters has no reading', async () => {
    const r = read(
      true,
      {
        'd-main': [
          { ts: bucket - 2 * H, max: 100 },
          { ts: bucket - H, max: 120 },
          { ts: bucket, max: 999 },
        ],
        'd-m2': [{ ts: bucket - H, max: 30 }],
      },
      { 'd-main': [{ ts: bucket, max: 50 }] },
    );
    await settled(r);
    expect(points(r)).toEqual([
      [bucket - 2 * H, null],
      [bucket - H, 150],
      [bucket, null],
    ]);
  });
});
