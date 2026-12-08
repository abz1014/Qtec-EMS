import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './client';
import { useTodayEnergy } from './queries';

afterEach(() => vi.restoreAllMocks());

// X3Q-P3-01: an inline `select` made a new Map on every render, so everything memoised on it (the Status Table
// rows and CSV) changed on every render and the page re-rendered in a loop that starved route changes.
describe('useTodayEnergy', () => {
  it('returns the same Map across re-renders while the data is unchanged', async () => {
    vi.spyOn(api, 'devices').mockResolvedValue([{ id: 'm1', enabled: true }] as never);
    vi.spyOn(api, 'nodeEnergy').mockResolvedValue({
      devices: [{ deviceId: 'm1', total: 5, complete: true }],
    } as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result, rerender } = renderHook(() => useTodayEnergy(), { wrapper });
    await waitFor(() => expect(result.current).toBeDefined());
    const first = result.current;
    rerender();
    rerender();
    expect(result.current).toBe(first);
  });
});
