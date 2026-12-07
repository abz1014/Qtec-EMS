import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_TARIFF } from '@qtech-ems/contracts';
import { PREVIEW_BADGE, useTariffPreviewBadge } from './useTariffPreviewBadge';

const answer = (t: unknown) => {
  const f = vi.fn(
    async () =>
      new Response(JSON.stringify(t), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', f);
  return f;
};
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

afterEach(() => vi.unstubAllGlobals());

describe('useTariffPreviewBadge', () => {
  it('returns the Preview badge while the tariff is unset', async () => {
    answer(EMPTY_TARIFF);
    const { result } = renderHook(() => useTariffPreviewBadge(true), { wrapper });
    await waitFor(() => expect(result.current).toBe(PREVIEW_BADGE));
  });

  it('returns nothing once the tariff rates are set', async () => {
    const f = answer({ ...EMPTY_TARIFF, offPeakRatePerKwh: 30 });
    const { result } = renderHook(() => useTariffPreviewBadge(true), { wrapper });
    await waitFor(() => expect(f).toHaveBeenCalled());
    expect(result.current).toBeUndefined();
  });

  it('is disabled for other gadget types and asks nothing', () => {
    const f = answer(EMPTY_TARIFF);
    const { result } = renderHook(() => useTariffPreviewBadge(false), { wrapper });
    expect(result.current).toBeUndefined();
    expect(f).not.toHaveBeenCalled();
  });
});
