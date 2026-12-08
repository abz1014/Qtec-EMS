import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { GadgetDoc } from '@qtech-ems/contracts';
import { IticBody } from './IticBody';

const alarmHistory = vi.fn();
vi.mock('@/shared/api/client', async (orig) => {
  const m = await orig<typeof import('@/shared/api/client')>();
  return { ...m, api: { ...m.api, alarmHistory: (...a: unknown[]) => alarmHistory(...a) } };
});
vi.mock('@/shared/api/queries', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/queries')>()),
  useDevices: () => ({ data: [] }),
}));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({ useHierarchy: () => ({ data: undefined }) }));
vi.mock('@/shared/site', () => ({ useActiveSite: () => ({ siteId: 's1', isLoading: false }) }));
vi.mock('@/design/charts/presets', () => ({ PresetChart: () => <div role="img" /> }));

const doc = { id: 'g', title: 'T', type: 'itic_scatter', sources: [] } as unknown as GadgetDoc;
const body = (maximized: boolean) => (
  <IticBody
    doc={doc}
    period="last_30d"
    maximized={maximized}
    sources={{ deviceIds: null, groups: null }}
  />
);

describe('IticBody requests', () => {
  it('asks once per page when the card and its Maximize copy are both mounted', async () => {
    const aborted: boolean[] = [];
    alarmHistory.mockImplementation(
      (f: { cursor?: string }, signal: AbortSignal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted.push(true);
            reject(new DOMException('aborted', 'AbortError'));
          });
          setTimeout(() => resolve({ items: [], nextCursor: f.cursor ? null : 'c1' }), 20);
        }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          {body(false)}
          {body(true)}
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(alarmHistory.mock.calls.length).toBeGreaterThanOrEqual(2));
    await new Promise((r) => setTimeout(r, 120));
    // page 1 and page 2, nothing cancelled or repeated
    expect(alarmHistory).toHaveBeenCalledTimes(2);
    expect(aborted).toEqual([]);
  });
});
