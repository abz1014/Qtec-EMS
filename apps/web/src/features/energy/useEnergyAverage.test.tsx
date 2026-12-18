import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEnergyAverage } from './useEnergyAverage';

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('useEnergyAverage when the request changes', () => {
  it("never gives the previous request's basis as the answer to the new one", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const ids = new URL(String(input), 'http://x').searchParams.getAll('deviceId');
        if (ids.length > 1) await gate;
        return json({ unit: 'day', dataUnits: ids.length, periodUnits: 30, estimatedMinutes: 0 });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const base = {
      tagKey: 'e_act_del',
      from: 1,
      to: 2 * 86_400_000,
      unit: 'day' as const,
      enabled: true,
    };
    const { result, rerender } = renderHook(
      ({ ids }: { ids: string[] }) => useEnergyAverage({ ...base, deviceIds: ids }),
      { wrapper, initialProps: { ids: ['a'] } },
    );
    await waitFor(() => expect(result.current.basis?.dataUnits).toBe(1));
    expect(result.current.pending).toBe(false);

    rerender({ ids: ['a', 'b'] });
    await waitFor(() => expect(result.current.pending).toBe(true));
    expect(result.current.basis).toBeUndefined();
    release();
    await waitFor(() => expect(result.current.basis?.dataUnits).toBe(2));
    expect(result.current.pending).toBe(false);
  });
});
