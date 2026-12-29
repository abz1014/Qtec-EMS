import { act, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveStore } from '@/shared/live/store';
import { OneLineEntry } from '../OneLineEntry';
import { twoBranch } from './testTree';

vi.mock('@/shared/api/shiftEnergy', () => ({
  useShiftEnergy: () => ({ shift: null, byDevice: new Map(), state: 'loading' }),
}));

/** The API as far as the page needs it; `/overview` fails when asked to. */
function server(overviewFails: boolean) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    const path = new URL(String(input), 'http://x').pathname.replace(/^.*?\/v1|^\/api/, '');
    asked.push(path);
    if (path === '/overview' && overviewFails)
      return Promise.resolve(new Response('{}', { status: 500 }));
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/sites') body = [{ id: 's', name: 'Site' }];
    else if (path === '/hierarchy') body = twoBranch(1, 1);
    else if (path === '/overview') body = { generated_at: '2026-12-03T11:00:00Z', devices: [] };
    else if (path === '/weather') body = { configured: false };
    return Promise.resolve(
      new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }),
    );
  });
  return asked;
}

async function page(stream: 'live' | 'down', overviewFails: boolean) {
  const asked = server(overviewFails);
  act(() => liveStore.getState().setStatus(stream));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <OneLineEntry />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(utils.container.querySelectorAll('.dg-meter[data-device]')).toHaveLength(2),
  );
  await waitFor(() => {
    expect(asked).toContain('/overview');
    expect(qc.isFetching()).toBe(0);
  });
  return utils;
}

const words = (c: HTMLElement) =>
  [...c.querySelectorAll('.dg-meter .dg-status')].map((t) => t.textContent!);

afterEach(() => {
  liveStore.getState().reset();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the one-line page and a screen that is not updating', () => {
  it('says so under every plate with the live stream down and the last poll failed', async () => {
    const { container } = await page('down', true);
    await waitFor(() => expect(words(container)).toHaveLength(2));
    for (const w of words(container)) expect(['Screen not updating', 'Not updating']).toContain(w);
  });

  it.each([
    ['the stream is down and the poll answers', 'down', false],
    ['the stream is live and the poll failed', 'live', true],
  ] as const)('does not say so while %s', async (_case, stream, fails) => {
    const { container } = await page(stream, fails);
    expect(words(container).filter((w) => /updating/i.test(w))).toEqual([]);
  });
});
