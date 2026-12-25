import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { AuditPage, formatAuditTime } from './AuditPage';

// The mock audit log seeds 400 events 45 minutes apart back from Date.now() when its module loads, and
// the default period (last 7 days from Pakistan midnight) holds 200+ of them only after ~06:00 PKT. Pin
// the clock (Date only, so waitFor and timers stay real) before any import is evaluated, at 14:00 PKT.
vi.hoisted(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T09:00:00Z'));
});

afterAll(() => vi.useRealTimers());
afterEach(() => vi.unstubAllGlobals());

const auditCalls = (calls: { path: string }[]) => calls.filter((c) => c.path === '/audit');

describe('AuditPage', () => {
  it('lists events with labels and loads more', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <AuditPage />);
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row').length).toBe(101); // header + 100
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() =>
      expect(within(screen.getByRole('table')).getAllByRole('row').length).toBe(201),
    );
    expect(auditCalls(calls).length).toBe(2);
  });

  it('sends the filters as query parameters on Apply', async () => {
    const { qc, calls } = backend('admin');
    const urls: string[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (i: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(i));
      return real(i, init);
    });
    wrap(qc, <AuditPage />);
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'this_week' } });
    fireEvent.change(screen.getByLabelText('Action group'), { target: { value: 'users' } });
    fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'admin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(urls.some((u) => u.includes('actor=admin'))).toBe(true));
    const u = new URL(
      urls.find((x) => x.includes('actor=admin'))!,
      'http://x',
    );
    expect(u.searchParams.getAll('action')).toContain('user_create');
    expect(u.searchParams.get('from')).toMatch(/T06:00:00\+05:00$/); // this week starts on the production day (F-1b)
    expect(u.searchParams.get('limit')).toBe('100');
    expect(auditCalls(calls).length).toBeGreaterThan(1);
  });

  it('expands the detail of a row', async () => {
    wrap(backend('admin').qc, <AuditPage />);
    const btn = (await screen.findAllByRole('button', { name: /Show detail of event/ }))[0]!;
    fireEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
  });

  it('words a settings change with the old and the new value', async () => {
    wrap(backend('admin').qc, <AuditPage />);
    const table = await screen.findByRole('table');
    const row = within(table).getAllByRole('row', { name: /site site1/ });
    for (const r of row) {
      const b = within(r).queryByRole('button');
      if (b) fireEvent.click(b);
    }
    expect(screen.getAllByText(/Voltage warning: not set -> 5 %/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Contract maximum demand: 1000 kW -> 1100 kW/)[0]).toBeVisible();
  });

  it('says so when the search hides every loaded row but more pages exist', async () => {
    wrap(backend('admin').qc, <AuditPage />);
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('Search loaded rows'), {
      target: { value: 'zzz-no-match' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(
      await screen.findByText('No loaded events match. Load more to search further.'),
    ).toBeInTheDocument();
  });

  it('formats times in Pakistan time', () => {
    expect(formatAuditTime('2026-12-04T16:16:19Z')).toBe('04 Dec 2026 21:16:19');
  });
});
