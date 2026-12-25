import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { AlarmRulesPage } from './AlarmRulesPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

const putSite = (body: object) =>
  fetch('/api/v1/settings/site/site1', { method: 'PUT', body: JSON.stringify(body) });

const demandRule = {
  id: 'r-demand',
  siteId: 'site1',
  kind: 'demand_mdi',
  scopeNodeId: null,
  enabled: true,
  priority: 'medium',
  params: {},
  updatedAt: '2026-12-01T00:00:00Z',
  revision: 1,
};

describe('AlarmRulesPage', () => {
  it.each([
    [1, 'change it in Setup › Utility connection (bill).', /Set the sanctioned load in Setup/],
    [2, 'change it under Limits and targets.', /Needs the contract maximum demand under Limits/],
  ])(
    'with %i utility connection(s) says where the contract figure is typed',
    async (n, top, hint) => {
      const json = (body: object) => new Response(JSON.stringify(body), { status: 200 });
      const { qc, calls } = backend('engineer', (method, path) => {
        if (method !== 'GET') return undefined;
        if (path === '/alarms/rules') return json({ rules: [demandRule] });
        if (path === '/billing/sites/site1') {
          return json({ connections: Array.from({ length: n }, () => ({})) });
        }
        return undefined;
      });
      wrap(qc, <AlarmRulesPage />);
      // the words for one connection are also what two must not turn into once the billing answer is in
      await waitFor(() => expect(calls.some((c) => c.path.startsWith('/billing/'))).toBe(true));
      await waitFor(() => expect(qc.isFetching()).toBe(0));
      await waitFor(() => expect(document.body).toHaveTextContent(top));
      const card = await screen.findByRole('region', { name: /Demand.*rule, Whole site/i });
      const box = card.querySelector('input[inputmode="decimal"]')!;
      await waitFor(() => expect(box).toHaveAccessibleDescription(hint));
    },
  );

  it('gives the warning first and the alarm second on a two-level rule', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const volts = await screen.findByRole('region', { name: 'Phase voltage rule, Whole site' });
    expect(volts).toHaveTextContent('warns at 6 and alarms at 10 % from nominal');
    const pf = screen.getByRole('region', { name: 'Power factor rule, Whole site' });
    expect(pf).toHaveTextContent('warns at 0.92 and alarms at 0.9 (lagging)');
  });

  it('says there is no warning when the alarm is the stricter value', async () => {
    const { qc } = backend('engineer');
    await putSite({ voltageAlarmPct: 5, pfAlarmMin: 0.95 });
    wrap(qc, <AlarmRulesPage />);
    const volts = await screen.findByRole('region', { name: 'Phase voltage rule, Whole site' });
    await waitFor(() => expect(volts).toHaveTextContent('alarms at 5 % from nominal, no warning'));
    expect(volts).not.toHaveTextContent('warns at');
    const pf = screen.getByRole('region', { name: 'Power factor rule, Whole site' });
    expect(pf).toHaveTextContent('alarms at 0.95 (lagging), no warning');
  });

  it('gives both frequency numbers at the boxes and says a typed nominal drops one', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const card = await screen.findByRole('region', { name: 'Frequency rule, Whole site' });
    const [nominal, tol] = [...card.querySelectorAll('input[inputmode="decimal"]')];
    for (const box of [nominal!, tol!])
      expect(box).toHaveAccessibleDescription(/warns at 0.5 Hz and alarms at 1 Hz/);
    expect(nominal).toHaveAccessibleDescription(/the 1 Hz alarm is dropped/);
  });

  it('an engineer changes the voltage band and priority and saves the rule', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const card = await screen.findByRole('region', { name: 'Phase voltage rule, Whole site' });
    const tol = card.querySelectorAll('input[inputmode="decimal"]')[1] as HTMLInputElement;
    fireEvent.change(tol, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rule: Phase voltage, Whole site' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toMatch(/\/alarms\/rules\//);
    expect(put.body).toMatchObject({ params: { nominalV: null, tolPct: 12 }, priority: 'high' });
  });

  it('rejects a nonsense value before saving', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const card = await screen.findByRole('region', { name: 'Power factor rule, Whole site' });
    fireEvent.change(card.querySelector('input[inputmode="decimal"]')!, { target: { value: '3' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Minimum power factor must be above 0 and at most 1',
    );
    expect(off(screen.getByRole('button', { name: 'Save rule: Power factor, Whole site' }))).toBe(
      true,
    );
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('marks a bad delay on its own field and blocks saving', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const card = await screen.findByRole('region', { name: 'Power factor rule, Whole site' });
    const raise = card.querySelector('input[inputmode="numeric"]') as HTMLInputElement;
    fireEvent.change(raise, { target: { value: 'x' } });
    expect(await screen.findByText(/Whole seconds, 0 to/)).toBeInTheDocument();
    expect(raise).toHaveAttribute('aria-invalid', 'true');
    expect(off(screen.getByRole('button', { name: 'Save rule: Power factor, Whole site' }))).toBe(
      true,
    );
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it.each(['viewer', 'operator'] as const)(
    '%s reads the rules and sees why they cannot edit',
    async (role) => {
      const { qc, calls } = backend(role);
      wrap(qc, <AlarmRulesPage />);
      const card = await screen.findByRole('region', { name: 'Phase voltage rule, Whole site' });
      expect(card.querySelector('input[inputmode="decimal"]')).toHaveAttribute('readonly');
      expect(screen.getAllByText('Engineers can change this').length).toBeGreaterThan(0);
      const save = screen.getByRole('button', { name: 'Save rule: Phase voltage, Whole site' });
      expect(off(save)).toBe(true);
      fireEvent.click(save);
      expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    },
  );

  it.each(['viewer', 'operator'] as const)(
    '%s: the add-a-rule selects are inert too (X3Q-P4-03)',
    async (role) => {
      const { qc } = backend(role);
      wrap(qc, <AlarmRulesPage />);
      const panel = (await screen.findByText('Add a rule for part of the plant')).closest(
        'section',
      ) as HTMLElement;
      const selects = panel.querySelectorAll('select');
      expect(selects).toHaveLength(3);
      selects.forEach((el) => {
        expect(el).toBeDisabled();
        expect(el).toHaveAttribute('title', 'Engineers can change this');
      });
    },
  );

  it('an engineer can use the add-a-rule selects', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const panel = (await screen.findByText('Add a rule for part of the plant')).closest(
      'section',
    ) as HTMLElement;
    panel.querySelectorAll('select').forEach((el) => expect(el).toBeEnabled());
  });
});

describe('adding a rule for part of the plant', () => {
  it('sends one rule for a double click', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const panel = (await screen.findByText('Add a rule for part of the plant')).closest(
      'section',
    ) as HTMLElement;
    const scope = within(panel).getByRole('combobox', { name: 'Applies to' });
    await waitFor(() => expect(scope.querySelectorAll('option').length).toBeGreaterThan(1));
    fireEvent.change(scope, { target: { value: scope.querySelectorAll('option')[1]!.value } });
    const yes = within(panel).getByRole('button', { name: 'Add rule' });
    await act(async () => {
      fireEvent.click(yes);
      fireEvent.click(yes);
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});

describe('"Save rule"', () => {
  it('sends one save for a double click', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await screen.findByRole('region', { name: 'Phase voltage rule, Whole site' });
    fireEvent.click(within(c).getByRole('checkbox', { name: /enabled|on/i }));
    const yes = within(c).getByRole('button', { name: 'Save rule: Phase voltage, Whole site' });
    await waitFor(() => expect(off(yes)).toBe(false));
    await act(async () => {
      fireEvent.click(yes);
      fireEvent.click(yes);
    });
    expect(calls.filter((x) => x.method === 'PUT' || x.method === 'PATCH')).toHaveLength(1);
  });
});
