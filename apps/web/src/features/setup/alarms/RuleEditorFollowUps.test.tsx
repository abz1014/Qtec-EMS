import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockRules, setMockRules } from '@/shared/api/mock/alarms';
import { json } from '@/shared/api/mock/handlers/types';
import { backend, wrap } from '../testBackend';
import { AlarmRulesPage } from './AlarmRulesPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

/** A W5 rule on Utilities: the only kind with a Delete button. */
const w5Util = () => ({
  id: 'w5-util',
  siteId: 'site1',
  kind: 'voltage_ln' as const,
  scopeNodeId: 'util',
  enabled: true,
  priority: 'high' as const,
  params: { nominalV: null, tolPct: null },
  raiseDelayS: 5,
  clearDelayS: 10,
  updatedAt: '2026-12-01T09:00:00.000Z',
});
const utilCard = () => screen.findByRole('region', { name: 'Phase voltage rule, Utilities' });
const conflict = () =>
  json(
    {
      statusCode: 409,
      error: 'Conflict',
      message: 'rule was changed by someone else (current revision 2); reload and retry',
      details: { currentRevision: 2 },
    },
    409,
  );
/** A save bumps updatedAt: the card remounts. Waits for the old one to go and returns the new one. */
const remounted = async (old: HTMLElement) => {
  await waitFor(() => expect(old.isConnected).toBe(false));
  return utilCard();
};
const confirmDelete = async (c: HTMLElement) => {
  fireEvent.click(within(c).getByRole('button', { name: 'Delete Phase voltage rule, Utilities' }));
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
  );
};

describe('W5 rule notes live on the page (F1, F6)', () => {
  it('a delete that hits a 409 keeps its message when the refetch gives the card a new updatedAt', async () => {
    const { qc } = backend('engineer', (method) => {
      if (method !== 'DELETE') return undefined;
      // someone else changed the rule: the next list carries a new updatedAt, so the card remounts
      setMockRules(
        mockRules().map((r) =>
          r.id === 'w5-util' ? { ...r, updatedAt: '2026-12-02T10:00:00.000Z' } : r,
        ),
      );
      return conflict();
    });
    setMockRules([...mockRules(), w5Util()]);
    wrap(qc, <AlarmRulesPage />);
    const before = await utilCard();
    await confirmDelete(before);
    await waitFor(() => expect(before.isConnected).toBe(false)); // remounted
    const after = await utilCard();
    expect(within(after).getByRole('alert')).toHaveTextContent(/changed by someone else/);
  });

  it('"Saved." and an error note are cleared by the next edit', async () => {
    let fail = false;
    const { qc } = backend('engineer', (method) =>
      method === 'PUT' && fail
        ? json({ statusCode: 400, error: 'Bad Request', message: 'tolPct: too big' }, 400)
        : undefined,
    );
    setMockRules([...mockRules(), w5Util()]);
    wrap(qc, <AlarmRulesPage />);
    let c = await utilCard();
    const tol = () => within(c).getAllByRole('textbox')[1]!;
    fireEvent.change(tol(), { target: { value: '8' } });
    fireEvent.click(within(c).getByRole('button', { name: /^Save rule/ }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    c = await remounted(c);
    fireEvent.change(tol(), { target: { value: '9' } });
    expect(within(c).queryByText('Saved.')).toBeNull();
    fail = true;
    fireEvent.click(within(c).getByRole('button', { name: /^Save rule/ }));
    expect(await within(c).findByText('tolPct: too big')).toBeInTheDocument();
    fireEvent.change(tol(), { target: { value: '10' } });
    expect(within(c).queryByText('tolPct: too big')).toBeNull();
  });

  it('the note of a deleted rule is dropped: a rule that comes back with the same id starts clean', async () => {
    const { qc } = backend('engineer');
    setMockRules([...mockRules(), w5Util()]);
    wrap(qc, <AlarmRulesPage />);
    let c = await utilCard();
    fireEvent.change(within(c).getAllByRole('textbox')[1]!, { target: { value: '8' } });
    fireEvent.click(within(c).getByRole('button', { name: /^Save rule/ }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    c = await remounted(c);
    await confirmDelete(c);
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Phase voltage rule, Utilities' })).toBeNull(),
    );
    // focus is kept on the page, not dropped to the body
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Alarm rules' }));
    setMockRules([...mockRules(), w5Util()]);
    await qc.invalidateQueries({ queryKey: ['alarms'] });
    c = await utilCard();
    expect(within(c).queryByText('Saved.')).toBeNull();
  });
});

describe('W5 writes carry the revision (F3)', () => {
  it('PUT sends If-Match, and Delete waits for the revision', async () => {
    const { qc, calls } = backend('engineer');
    setMockRules([...mockRules(), w5Util()]);
    wrap(qc, <AlarmRulesPage />);
    const c = await utilCard();
    fireEvent.change(within(c).getAllByRole('textbox')[1]!, { target: { value: '8' } });
    fireEvent.click(within(c).getByRole('button', { name: /^Save rule/ }));
    await waitFor(() => expect(calls.some((x) => x.method === 'PUT')).toBe(true));
    expect(calls.find((x) => x.method === 'PUT')!.headers.get('If-Match')).toBe('1');
  });

  it('is disabled while the rule list with revisions has not loaded', async () => {
    const { qc } = backend('engineer', (method, path, _b, _h, url) =>
      method === 'GET' && path === '/alarms/rules' && url.searchParams.get('include') === 'all'
        ? (new Promise<Response>(() => undefined) as unknown as Response)
        : undefined,
    );
    setMockRules([...mockRules(), w5Util()]);
    wrap(qc, <AlarmRulesPage />);
    const c = await utilCard();
    expect(
      within(c).getByRole('button', { name: 'Delete Phase voltage rule, Utilities' }),
    ).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('meters with the same name and the same path (F5)', () => {
  it('are told apart by their device id', async () => {
    const { qc } = backend('engineer');
    const res = await fetch('/api/v1/hierarchy', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': '1' },
      body: JSON.stringify({
        siteId: 'site1',
        nodes: [
          { id: 'site1', parentId: null, kind: 'site', name: 'Plant' },
          { id: 'a', parentId: 'site1', kind: 'area', name: 'Line 1' },
          { id: 'm1', parentId: 'a', kind: 'meter', name: 'Feeder', deviceId: 'mtr-10' },
          { id: 'm2', parentId: 'a', kind: 'meter', name: 'Feeder', deviceId: 'mtr-11' },
          { id: 'm3', parentId: 'a', kind: 'meter', name: 'Other', deviceId: 'mtr-12' },
        ].map((n) => ({ deviceId: null, isTotal: false, ...n })),
      }),
    });
    expect(res.status).toBe(200);
    wrap(qc, <AlarmRulesPage />);
    const c = await screen.findByRole('region', {
      name: 'Demand rule Site demand (MDI), Whole site',
    });
    fireEvent.click(within(c).getByRole('radio', { name: 'Specific meter' }));
    const names = within(within(c).getByRole('combobox', { name: 'Meter or device' }))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(names).toContain('Feeder (Line 1) [mtr-10]');
    expect(names).toContain('Feeder (Line 1) [mtr-11]');
    expect(names).toContain('Other');
  });
});
