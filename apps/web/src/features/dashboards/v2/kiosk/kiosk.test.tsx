import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, ME_KEY } from '@/app/auth';
import {
  KIOSK_HEARTBEAT_MS,
  parseKiosk,
  rotateList,
  rotatePath,
  withoutKiosk,
} from './kioskParams';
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
  it('keeps 30.4 as 30 with no note, and notes values that really change', () => {
    expect(parseKiosk('?kiosk=1&every=30.4')).toMatchObject({ every: 30, note: null });
    expect(parseKiosk('?kiosk=1&every=29.6')).toMatchObject({ every: 30, note: null });
    expect(parseKiosk('?kiosk=1&every=29.4').note).toMatch(/outside 30-600; using 30 s/);
    expect(parseKiosk('?kiosk=1&every=600.4')).toMatchObject({ every: 600, note: null });
  });
  it('says so when rotate entries are dropped or fewer than 2 remain', () => {
    expect(parseKiosk('?kiosk=1&rotate=a,b').note).toBeNull();
    expect(parseKiosk('?kiosk=1').note).toBeNull();
    expect(parseKiosk('?kiosk=1&rotate=a,<bad>,b').note).toBe(
      '1 rotate entries were not valid and were ignored.',
    );
    expect(parseKiosk('?kiosk=1&rotate=a').note).toBe(
      'Rotation needs at least 2 dashboards; showing this one.',
    );
    expect(parseKiosk('?kiosk=1&rotate=<bad>,a/b/c').note).toBe(
      '2 rotate entries were not valid and were ignored. Rotation needs at least 2 dashboards; showing this one.',
    );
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
  it('resolves bare ids against the folder where kiosk started, mixed with full ids', () => {
    const entries = ['summary', 'operations/live', 'annual'];
    const list = rotateList(entries, 'plant-energy');
    expect(list).toEqual([
      '/dashboards/plant-energy/summary',
      '/dashboards/operations/live',
      '/dashboards/plant-energy/annual',
    ]);
    // after rotating into another folder the start folder is unchanged, so the list is too
    expect(rotateList(entries, 'plant-energy')).toEqual(list);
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

  it.each(['viewer', 'operator', 'engineer', 'admin'])(
    'asks /auth/me at once and then every 2 minutes for the %s role, as a normal request',
    async (role) => {
      expect(KIOSK_HEARTBEAT_MS).toBe(2 * 60_000);
      mount(role);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(meCalls()).toBe(1);
      await act(() => vi.advanceTimersByTimeAsync(KIOSK_HEARTBEAT_MS * 2 + 1000));
      expect(meCalls()).toBe(3);
      for (const c of fetchMock.mock.calls) {
        const h = ((c as unknown[])[1] as RequestInit | undefined)?.headers ?? {};
        expect((h as Record<string, string>)['X-Background']).toBeUndefined();
      }
    },
  );
  it('does nothing outside kiosk mode', async () => {
    mount('viewer', false);
    await act(() => vi.advanceTimersByTimeAsync(KIOSK_HEARTBEAT_MS * 2 + 1000));
    expect(meCalls()).toBe(0);
  });
});

function AuthStub({ children }: { qc: QueryClient; children: React.ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}
