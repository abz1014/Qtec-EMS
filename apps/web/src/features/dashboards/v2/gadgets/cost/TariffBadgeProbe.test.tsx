import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_TARIFF } from '@qtech-ems/contracts';
import { PREVIEW_BADGE, TariffBadgeProbe } from './TariffBadgeProbe';

const answer = (t: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(t), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  );
const mount = (onChange: (b: string | undefined) => void) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TariffBadgeProbe onChange={onChange} />
    </QueryClientProvider>,
  );

afterEach(() => vi.unstubAllGlobals());

describe('TariffBadgeProbe', () => {
  it('asks the card for the Preview badge while the tariff is unset', async () => {
    answer(EMPTY_TARIFF);
    const onChange = vi.fn();
    mount(onChange);
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(PREVIEW_BADGE));
  });

  it('asks for no badge once the tariff rates are set', async () => {
    answer({ ...EMPTY_TARIFF, offPeakRatePerKwh: 30 });
    const onChange = vi.fn();
    mount(onChange);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange).not.toHaveBeenCalledWith(PREVIEW_BADGE);
  });
});
