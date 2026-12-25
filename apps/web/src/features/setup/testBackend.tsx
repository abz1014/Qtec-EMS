import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import type { Role } from '@qtech-ems/contracts';
import { permissionsForRole } from '@qtech-ems/contracts';
import { AuthProvider, ME_KEY } from '@/app/auth';
import { resetMockAlarms } from '@/shared/api/mock/alarms';
import { mockHandlers } from '@/shared/api/mock/handlers';
import { initMockAuth } from '@/shared/api/mock/handlers/auth';
import { resetMockBilling } from '@/shared/api/mock/handlers/billing';
import { resetMockKpi } from '@/shared/api/mock/handlers/kpi';
import { resetMockHierarchy } from '@/shared/api/mock/handlers/hierarchy';
import { resetMockSecurity } from '@/shared/api/mock/handlers/security';
import { resetMockSettings } from '@/shared/api/mock/handlers/settings';
import { resetMockProductionCalendar } from '@/shared/api/mock/handlers/productionCalendar';

export type Override = (
  method: string,
  path: string,
  body: unknown,
  headers: Headers,
  url: URL,
) => Response | undefined;

/** Stubs fetch with the mock API (optionally overridden per request) and returns a signed-in client. */
export function backend(role: Role, override?: Override) {
  window.history.replaceState(null, '', `/?mockRole=${role}`);
  sessionStorage.clear();
  initMockAuth();
  resetMockHierarchy();
  resetMockSettings();
  resetMockProductionCalendar();
  resetMockKpi();
  resetMockBilling();
  resetMockSecurity();
  resetMockAlarms();
  const calls: { method: string; path: string; body: unknown; headers: Headers }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname.replace('/api/v1', '');
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const headers = new Headers(init?.headers);
    calls.push({ method, path, body, headers });
    const o = override?.(method, path, body, headers, url);
    if (o) return o;
    for (const h of mockHandlers) {
      const r = h({ path, url, method, body, headers });
      if (r) return r;
    }
    return new Response('{}', { status: 404 });
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(ME_KEY, {
    user: { id: `u-${role}`, username: role, displayName: `Mock ${role}`, role },
    permissions: permissionsForRole(role),
    authEnabled: true,
  });
  return { qc, calls };
}

export const wrap = (qc: QueryClient, ui: ReactNode) =>
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AuthProvider>{ui}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
