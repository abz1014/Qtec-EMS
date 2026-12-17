import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { addLabelDays } from '@qtech-ems/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../../testBackend';
import { ProductionDayPage } from './ProductionDayPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

describe('ProductionDayPage', () => {
  it('shows the default calendar and today as a production day', async () => {
    const { qc } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    expect(await screen.findByTestId('pd-today')).toHaveTextContent('running since 06:00');
    const table = screen.getByRole('table', { name: 'Production calendar rules' });
    expect(within(table).getByText('From the beginning')).toBeInTheDocument();
    expect(
      within(table).getByText('A 06:00-14:00, B 14:00-22:00, C 22:00-06:00'),
    ).toBeInTheDocument();
    expect(within(table).getByText('In force now')).toBeInTheDocument();
    // the first rule has no Edit or Delete
    expect(within(table).queryByRole('button', { name: /Edit rule/ })).toBeNull();
  });

  it('an engineer can read but not change', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <ProductionDayPage />);
    const add = await screen.findByRole('button', {
      name: 'Change day start or shifts from a date',
    });
    expect(off(add)).toBe(true);
  });

  it('an admin adds a 07:00 day with two 12 h shifts from a date, then edits and deletes it', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change day start or shifts from a date' }),
    );
    const from = addLabelDays(
      (await screen.findByTestId('pd-today')).textContent
        ? new Date().toISOString().slice(0, 10)
        : '',
      5,
    );
    fireEvent.change(screen.getByLabelText(/Applies from/), { target: { value: from } });
    fireEvent.change(screen.getByLabelText(/Day starts at/), { target: { value: '07:00' } });
    fireEvent.change(screen.getByLabelText('Shift 1 name'), { target: { value: 'Day' } });
    fireEvent.change(screen.getByLabelText('Shift 1 length (hours)'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('Shift 2 name'), { target: { value: 'Night' } });
    fireEvent.change(screen.getByLabelText('Shift 2 length (hours)'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove shift 3' }));
    expect(screen.getByTestId('shift-total')).toHaveTextContent('24 h of 24 h');
    fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
    expect(await screen.findByText('Change added.')).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.path).toMatch(/production-calendar$/);
    expect(post.body).toEqual({
      effectiveFrom: from,
      dayStart: '07:00',
      shifts: [
        { name: 'Day', start: '07:00', lengthMinutes: 720 },
        { name: 'Night', start: '19:00', lengthMinutes: 720 },
      ],
    });
    const table = await screen.findByRole('table', { name: 'Production calendar rules' });
    expect(within(table).getByText('Starts later')).toBeInTheDocument();
    expect(within(table).getByText('Day 07:00-19:00, Night 19:00-07:00')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit rule 2' }));
    fireEvent.change(screen.getByLabelText(/Day starts at/), { target: { value: '08:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save change' }));
    expect(await screen.findByText('Change saved.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ dayStart: '08:00' });

    fireEvent.click(screen.getByRole('button', { name: 'Delete rule 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete rule 2' }));
    await waitFor(() => expect(screen.getByText('Rule deleted.')).toBeInTheDocument());
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  it('blocks the save and says why while the shifts do not add up to 24 hours', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change day start or shifts from a date' }),
    );
    fireEvent.change(screen.getByLabelText('Shift 1 length (hours)'), { target: { value: '9' } });
    expect(screen.getByTestId('form-problem')).toHaveTextContent('24 hours');
    expect(off(screen.getByRole('button', { name: 'Add change' }))).toBe(true);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});
