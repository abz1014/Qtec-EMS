import { renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '@/features/setup/testBackend';
import { HeldEnergyNote } from './HeldEnergyNote';
import { usePendingScan } from './pageQueries';

afterEach(() => vi.unstubAllGlobals());

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const decision = (n: number) => ({
  id: `item-${n}`,
  review: { id: `${n}`, totals: { status: 'pending' } },
});

/**
 * A list of decisions, newest first, served page by page as the API does. `add`: one more is decided after the first
 * page has been read, so that every later row moves down by one.
 */
function list(count: number, add = false) {
  const all = Array.from({ length: count }, (_, i) => decision(count - i));
  const asked: URLSearchParams[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const q = new URL(String(input), 'http://x').searchParams;
      asked.push(q);
      const [page, size] = [Number(q.get('page')), Number(q.get('pageSize'))];
      const res = json({
        items: all.slice((page - 1) * size, page * size),
        total: all.length,
        page,
        pageSize: size,
      });
      if (add && asked.length === 1) all.unshift(decision(count + 1));
      return res;
    }),
  );
  return asked;
}

async function scan() {
  const qc = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const { result } = renderHook(() => usePendingScan(), { wrapper });
  await waitFor(() => expect(result.current.data).toBeDefined());
  return result.current.data!.map((i) => Number(i.review!.id));
}

/** `from`, `from - 1`, ... down to `to`. */
const down = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, i) => from - i);

describe('the decisions a note reads (C-1)', () => {
  it.each([
    [51, 2],
    [1000, 20],
    [1200, 20],
  ])('of %i reads the newest, 50 a page, in %i requests', async (count, requests) => {
    const asked = list(count);
    expect(await scan()).toEqual(down(count, Math.max(1, count - 999)));
    expect(asked.map((q) => q.get('pageSize'))).toEqual(Array(requests).fill('50'));
  });

  it.each([51, 999])(
    'misses none of %i and takes none twice when one is decided between two pages',
    async (count) => {
      list(count, true);
      // the new one is above the first page, which was read before it: the next look has it
      expect(await scan()).toEqual(down(count, 1));
    },
  );

  it('keeps a pending decision that shares its item with an older one that is done', async () => {
    // one item, decided twice (a changed reading): only the decision's own id tells them apart
    const twice = (id: string, status: string) => ({
      id: 'item-1',
      review: { id, totals: { status } },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          items: [twice('2', 'pending'), twice('1', 'updated')],
          total: 2,
          page: 1,
          pageSize: 50,
        }),
      ),
    );
    expect(await scan()).toEqual([2]);
  });

  it('says "Could not check" when a later page fails', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => decision(i));
    const { qc } = backend('engineer', (_m, path, _b, _h, url) => {
      if (path !== '/energy-guard/reviews') return undefined;
      return url.searchParams.get('page') === '1'
        ? json({ items: rows, total: 120, page: 1, pageSize: 50 })
        : json({ message: 'late' }, 503);
    });
    wrap(qc, <HeldEnergyNote />);
    await waitFor(() =>
      expect(screen.getByTestId('held-note')).toHaveTextContent('Could not check'),
    );
  });
});
