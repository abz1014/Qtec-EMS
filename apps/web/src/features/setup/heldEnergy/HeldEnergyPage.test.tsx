import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockEnergyGuard } from '@/shared/api/mock/handlers/energyGuard';
import { HeldEnergyNote } from '@/shared/energyReview';
import { backend, wrap, type Override } from '../testBackend';
import { HeldEnergyPage } from './HeldEnergyPage';

beforeEach(() => {
  localStorage.clear();
  resetMockEnergyGuard();
});
afterEach(() => vi.unstubAllGlobals());

const WAITING = 'Readings waiting for review, oldest first';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const nothing: Override = (_m, path) =>
  path.startsWith('/energy-guard/')
    ? json({ items: [], total: 0, page: 1, pageSize: 50 })
    : undefined;

async function openFirst() {
  const table = await screen.findByRole('table', { name: WAITING });
  fireEvent.click(within(table).getAllByRole('button', { name: /^Review / })[0]!);
  await screen.findByRole('form', { name: 'Decision' });
}
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save decision' }));
const note = (text: string) =>
  fireEvent.change(screen.getByLabelText(/Note \(required\)/), { target: { value: text } });
const posts = <T extends { method: string }>(calls: T[]) =>
  calls.filter((c) => c.method === 'POST');

describe('held energy readings', () => {
  it('lists the waiting jumps oldest first with the limit, its source and the wait', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    const table = await screen.findByRole('table', { name: WAITING });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('HVAC Plant');
    expect(rows[1]).toHaveTextContent('Compressor Room');
    expect(rows[0]).toHaveTextContent('900 kWh');
    expect(rows[0]).toHaveTextContent('At most 125 kWh');
    expect(rows[0]).toHaveTextContent('the default, because Max kW is not set');
    expect(rows[0]).toHaveTextContent('3 hours 55 minutes');
  });

  it('says so when nothing is held', async () => {
    const { qc } = backend('engineer', nothing);
    wrap(qc, <HeldEnergyPage />);
    expect(await screen.findByText('No readings are waiting for review.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Decisions' }));
    expect(await screen.findByText('No decisions yet.')).toBeInTheDocument();
  });

  it('shows why the reading was held, the readings around it, and only accept and reject', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await openFirst();
    expect(
      screen.getByText(
        'The counter rose by 900 kWh in 1 minute. This meter can use at most 125 kWh in that time.',
      ),
    ).toBeInTheDocument();
    const readings = screen.getByRole('table', { name: 'Counter readings around the jump' });
    expect(within(readings).getByText('Before the jump')).toBeInTheDocument();
    expect(within(readings).getByText('After the jump')).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(screen.getByText(/Every decision is final for now/)).toBeInTheDocument();
    expect(screen.queryByText(/meter replaced/i)).toBeNull();
  });

  it('asks for a choice and a note before anything is sent', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await openFirst();
    save();
    expect(screen.getByText('Choose accept or reject.')).toBeInTheDocument();
    expect(screen.getByText('Write a note saying why.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /^Reject/ }));
    note('   ');
    save();
    expect(screen.getByText('Choose which reading is wrong.')).toBeInTheDocument();
    expect(screen.getByText('Write a note saying why.')).toBeInTheDocument();
    expect(posts(calls)).toHaveLength(0);
  });

  it('accepts with a note, says when the totals will be right, and logs who and why', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await openFirst();
    fireEvent.click(screen.getByRole('radio', { name: /^Accept/ }));
    note(' The press line ran. ');
    save();
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Saved\. Totals are normally right by about \d\d:\d\d \(site time\)\./,
    );
    expect(posts(calls)[0]!.body).toEqual({ decision: 'accept', note: 'The press line ran.' });
    expect(screen.queryByRole('button', { name: 'Save decision' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decisions' }));
    const log = await screen.findByRole('table', { name: 'Log of decisions, newest first' });
    const row = within(log).getAllByRole('row')[1]!;
    expect(row).toHaveTextContent('engineer');
    expect(row).toHaveTextContent('Accepted');
    expect(row).toHaveTextContent('The press line ran.');
  });

  it('rejects the reading the person marks as wrong', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <HeldEnergyPage />);
    await openFirst();
    fireEvent.click(screen.getByRole('radio', { name: /^Reject/ }));
    fireEvent.click(screen.getByRole('radio', { name: /^After the jump/ }));
    note('Spike on the wire');
    save();
    await screen.findByRole('status');
    expect(posts(calls)[0]!.body).toEqual({
      decision: 'reject',
      wrongReading: 'current',
      note: 'Spike on the wire',
    });
    expect(screen.getByText(/Rejected \(the reading after the jump was wrong\)/)).toBeVisible();
  });

  it('says plainly who already decided it', async () => {
    const review = {
      id: '9',
      decision: 'reject',
      wrongReading: 'current',
      reviewedBy: 'sara',
      reviewedAt: '2026-12-24T09:32:00.000Z',
      note: 'Meter glitch',
      totals: { status: 'pending', expectedBy: '2026-12-24T09:45:00.000Z' },
    };
    const { qc } = backend('engineer', (method) =>
      method === 'POST' ? json({ message: 'x', details: { review } }, 409) : undefined,
    );
    wrap(qc, <HeldEnergyPage />);
    await openFirst();
    fireEvent.click(screen.getByRole('radio', { name: /^Accept/ }));
    note('ok');
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Already reviewed by sara (rejected) on 24 Dec 2026, 14:32:00. Their note: Meter glitch',
    );
    expect(screen.queryByText(/totals already include/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save decision' })).toBeNull();
  });

  it('keeps the form and shows the message when the calculation is busy', async () => {
    const message = 'The energy calculation is running. Nothing was saved; try again in a minute.';
    const { qc } = backend('engineer', (method) =>
      method === 'POST' ? json({ message }, 503) : undefined,
    );
    wrap(qc, <HeldEnergyPage />);
    await openFirst();
    fireEvent.click(screen.getByRole('radio', { name: /^Accept/ }));
    note('ok');
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${message}`);
    expect(screen.getByRole('button', { name: 'Save decision' })).toBeEnabled();
  });

  it.each(['viewer', 'operator'] as const)('a %s reads but cannot decide', async (role) => {
    const { qc } = backend(role);
    wrap(qc, <HeldEnergyPage />);
    const table = await screen.findByRole('table', { name: WAITING });
    expect(within(table).queryByRole('button', { name: /^Review / })).toBeNull();
    fireEvent.click(within(table).getAllByRole('button', { name: /^View / })[0]!);
    expect(
      await screen.findByText('Engineers and administrators decide this reading.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save decision' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('moves focus to the heading on open and back to the button on return', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await openFirst();
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Review HVAC Plant/),
    );
  });
});

describe('the note on a total', () => {
  const HOUR = 3_600_000;

  it('names what a total leaves out, with a link for people who may decide', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyNote from={Date.now() - 24 * HOUR} to={Date.now()} />);
    const p = await screen.findByTestId('held-note');
    expect(p).toHaveTextContent(
      'Energy held for review: 2 readings need review (Compressor Room, HVAC Plant, 1,800 kWh). They are not counted.',
    );
    expect(within(p).getByRole('link', { name: 'Review held readings' })).toHaveAttribute(
      'href',
      '/setup/held-energy',
    );
  });

  it('counts only the meters and the period of the total', async () => {
    const { qc } = backend('viewer');
    wrap(qc, <HeldEnergyNote from={Date.now() - 2 * HOUR} to={Date.now()} />);
    const p = await screen.findByTestId('held-note');
    expect(p).toHaveTextContent('1 reading needs review (Compressor Room, 900 kWh)');
    expect(within(p).queryByRole('link')).toBeNull();
  });

  it('is absent for other meters and when nothing is held', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HeldEnergyNote deviceIds={['mtr-1']} />);
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(screen.queryByTestId('held-note')).toBeNull();
  });

  it('stays until the totals show a decision', async () => {
    const { qc } = backend('engineer');
    wrap(
      qc,
      <>
        <HeldEnergyNote deviceIds={['mtr-12']} />
        <HeldEnergyPage />
      </>,
    );
    await openFirst();
    fireEvent.click(screen.getByRole('radio', { name: /^Accept/ }));
    note('ok');
    save();
    await waitFor(() =>
      expect(screen.getByTestId('held-note')).toHaveTextContent(
        /1 reviewed reading is not in the totals yet; totals are normally right by about \d\d:\d\d\./,
      ),
    );
  });

  it('says it could not check when the server fails, and nothing on SQL Server', async () => {
    const failing =
      (status: number): Override =>
      (_m, path) =>
        path.startsWith('/energy-guard/') ? json({ message: 'x' }, status) : undefined;
    const bad = backend('engineer', failing(500));
    const first = wrap(bad.qc, <HeldEnergyNote />);
    expect(await screen.findByText(/Could not check for held energy readings/)).toBeVisible();
    first.unmount();
    const mssql = backend('engineer', failing(400));
    wrap(mssql.qc, <HeldEnergyNote />);
    await waitFor(() => expect(mssql.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(mssql.qc.isFetching()).toBe(0));
    expect(screen.queryByTestId('held-note')).toBeNull();
  });
});
