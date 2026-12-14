import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { ReportParams } from '@qtech-ems/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useReportDownload } from './useReportDownload';

const params = {
  template: 'demand_mdi',
  sources: [],
  period: 'last_7d',
} as unknown as ReportParams;
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const runDto = (over: object) => ({
  id: 'r1',
  status: 'done',
  format: 'pdf',
  error: null,
  fileName: null,
  fileSize: 10,
  ...over,
});

const signals: AbortSignal[] = [];
const saved: string[] = [];
let submitFn: (init: RequestInit) => Promise<Response>;

beforeEach(() => {
  signals.length = 0;
  saved.length = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://x').pathname;
      if (p.endsWith('/reports/templates'))
        return json([{ id: 'demand_mdi', formats: ['pdf', 'csv'], retentionDays: 90 }]);
      if (p.endsWith('/reports/runs') && init?.method === 'POST') {
        if (init.signal) signals.push(init.signal);
        return submitFn(init);
      }
      if (p.endsWith('/file')) return new Response('bytes');
      if (p.includes('/reports/runs/')) return json(runDto({}));
      return json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const wrap = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);
const hang = (init: RequestInit) =>
  new Promise<Response>((_, reject) =>
    init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))),
  );

describe('useReportDownload', () => {
  it('aborts the request when the page is left', async () => {
    submitFn = hang;
    const { result, unmount } = renderHook(() => useReportDownload(params), { wrapper: wrap });
    await waitFor(() => expect(result.current.formats).toEqual(['pdf', 'csv']));
    act(() => void result.current.request('pdf'));
    await waitFor(() => expect(signals.length).toBe(1));
    unmount();
    expect(signals[0]!.aborted).toBe(true);
  });

  it('a second request aborts the first and shows only the second', async () => {
    submitFn = hang;
    const { result } = renderHook(() => useReportDownload(params), { wrapper: wrap });
    await waitFor(() => expect(result.current.formats.length).toBe(2));
    act(() => void result.current.request('pdf'));
    await waitFor(() => expect(signals.length).toBe(1));
    act(() => void result.current.request('csv'));
    await waitFor(() => expect(signals.length).toBe(2));
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
    expect(result.current.state).toEqual({ kind: 'busy', format: 'csv' });
  });

  it('saves as report.<format> when the run has no file name', async () => {
    submitFn = async () => json(runDto({ status: 'queued' }), 202);
    const { result } = renderHook(() => useReportDownload(params), { wrapper: wrap });
    await waitFor(() => expect(result.current.formats.length).toBe(2));
    await act(async () => {
      await result.current.request('pdf');
    });
    expect(saved).toEqual(['report.pdf']);
    expect(result.current.state).toEqual({ kind: 'ready', name: 'report.pdf' });
  });
});
