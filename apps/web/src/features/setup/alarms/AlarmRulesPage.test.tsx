import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { AlarmRulesPage } from './AlarmRulesPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

describe('AlarmRulesPage', () => {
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
