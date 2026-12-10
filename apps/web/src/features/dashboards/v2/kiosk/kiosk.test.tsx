import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ME_KEY } from '@/app/auth';
import { KIOSK_HEARTBEAT_MS, parseKiosk, rotatePath, withoutKiosk } from './kioskParams';
import { useKioskHeartbeat } from './useKiosk';

describe('parseKiosk', () => {
  it('is off without kiosk=1', () => {
    expect(parseKiosk('').active).toBe(false);
    expect(parseKiosk('?kiosk=0').active).toBe(false);
    expect(parseKiosk('?kiosk=1').active).toBe(true);
  });
  it('reads rotate ids and drops junk', () => {
    const p = parseKiosk('?kiosk=1&rotate=summary,operations/live,<bad>,a/b/c');
    expect(p.rotate).toEqual(['summary', 'operations/live']);
  });
  it('clamps every to 30-600 and says so', () => {
    expect(parseKiosk('?kiosk=1&every=5')).toMatchObject({ every: 30 });
    expect(parseKiosk('?kiosk=1&every=5').note).toMatch(/using 30 s/);
    expect(parseKiosk('?kiosk=1&every=9000')).toMatchObject({ every: 600 });
    expect(parseKiosk('?kiosk=1&every=120')).toMatchObject({ every: 120, note: null });
    expect(parseKiosk('?kiosk=1&every=abc').note).toMatch(/not a number/);
    expect(parseKiosk('?kiosk=1').every).toBe(60);
  });
  it('removes only the kiosk parameters', () => {
    expect(withoutKiosk('?kiosk=1&rotate=a,b&every=40&x=1')).toBe('?x=1');
    expect(withoutKiosk('?kiosk=1')).toBe('');
  });
  it('resolves rotate entries', () => {
    expect(rotatePath('live', 'operations')).toBe('/dashboards/operations/live');
    expect(rotatePath('plant-energy/summary', 'operations')).toBe(
      '/dashboards/plant-energy/summary',
    );
  });
});

describe('kiosk heartbeat', () => {
  const fetchMock = vi.fn(
    async () =>
      new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function Probe({ active }: { active: boolean }) {
    useKioskHeartbeat(active);
    return null;
  }
  function mount(role: string, active = true) {
    const qc = new QueryClient();
    qc.setQueryData(ME_KEY, {
      user: { id: 'u', username: 'u', displayName: 'U', role },
      permissions: [],
      authEnabled: true,
    });
    return render(
      <QueryClientProvider client={qc}>
        <AuthStub qc={qc}>
          <MemoryRouter>
            <Probe active={active} />
          </MemoryRouter>
        </AuthStub>
      </QueryClientProvider>,
    );
  }
  const meCalls = () =>
    fetchMock.mock.calls.filter((c) => String((c as unknown[])[0]).endsWith('/auth/me')).length;

  it('asks /auth/me every 10 minutes for a viewer in kiosk mode', async () => {
    mount('viewer');
    await act(() => vi.advanceTimersByTimeAsync(KIOSK_HEARTBEAT_MS * 2 + 1000));
    expect(meCalls()).toBeGreaterThanOrEqual(2);
  });
  it('does nothing for other roles, or outside kiosk mode', async () => {
    mount('engineer');
    mount('viewer', false);
    await act(() => vi.advanceTimersByTimeAsync(KIOSK_HEARTBEAT_MS * 2 + 1000));
    expect(meCalls()).toBe(0);
  });
});

import { AuthProvider } from '@/app/auth';
function AuthStub({ children }: { qc: QueryClient; children: React.ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}
