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
const REVIEWED = 'Decided readings, newest decision first';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const nothing: Override = (_m, path) =>
  path.startsWith('/energy-guard/')
    ? json({ items: [], total: 0, page: 1, pageSize: 50 })
    : undefined;
const failPost =
  (status: number, message: string, details?: unknown): Override =>
  (method) =>
    method === 'POST' ? json({ message, details }, status) : undefined;

const rows = (name: string) => within(screen.getByRole('table', { name })).getAllByRole('row');

/** Opens the waiting reading of a meter; the Compressor Room's by default. */
async function open(meter = 'Compressor Room') {
  const table = await screen.findByRole('table', { name: WAITING });
  fireEvent.click(
    within(table).getAllByRole('button', { name: new RegExp(`^(Review|View) ${meter}`) })[0]!,
  );
  await screen.findByRole('table', { name: 'Counter readings around the jump' });
}
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save decision' }));
const note = (text: string) =>
  fireEvent.change(screen.getByLabelText(/Why\? \(required\)/), { target: { value: text } });
const radio = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));
/** Save, then the confirmation. */
function send(yes: 'Yes, accept' | 'Yes, reject' = 'Yes, accept') {
  save();
  fireEvent.click(screen.getByRole('button', { name: yes }));
}
function accept(text = 'ok') {
  radio(/^Accept/);
  note(text);
  send();
}
const posts = <T extends { method: string }>(calls: T[]) =>
  calls.filter((c) => c.method === 'POST');

describe('held energy readings', () => {
  it('lists the waiting jumps oldest first with the limit, its source and the wait', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await screen.findByRole('table', { name: WAITING });
    const list = rows(WAITING).slice(1);
    expect(list).toHaveLength(6);
    expect(list[0]).toHaveTextContent('Old Compressor (retired)');
    expect(list[0]).toHaveTextContent('700 kvarh');
    expect(list[1]).toHaveTextContent('HVAC Plant');
    expect(list[1]).toHaveTextContent('the default, because Max kW is not set');
    expect(list[5]).toHaveTextContent('Packing Line');
  });

  it('filters by meter and date and says when nothing matches', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await screen.findByRole('table', { name: WAITING });
    fireEvent.change(screen.getByLabelText('Meter'), { target: { value: 'mtr-13' } });
    await waitFor(() => expect(rows(WAITING)).toHaveLength(3));
    fireEvent.change(screen.getByLabelText('Site'), { target: { value: 'site1' } });
    fireEvent.change(screen.getByLabelText('Reading to'), { target: { value: '2020-01-01' } });
    expect(await screen.findByText('No waiting readings match these filters.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Reading from'), { target: { value: '2020-01-02' } });
    expect(screen.getByRole('alert')).toHaveTextContent('must not be before');
    expect(calls.some((c) => c.path === '/energy-guard/held')).toBe(true);
  });

  it('pages the waiting list', async () => {
    const { qc } = backend('engineer', (_m, path, _b, _h, url) => {
      if (path !== '/energy-guard/held' || url.searchParams.get('status') !== 'open')
        return undefined;
      const items = Array.from({ length: 60 }, (_, i) => ({
        id: `1.${i}.${i + 1}`,
        status: 'open',
        deviceId: 'mtr-1',
        deviceName: `Meter ${i}`,
        deviceEnabled: true,
        retiredAt: null,
        previous: { time: '2026-12-01T00:00:00Z', value: 1 },
        current: { time: '2026-12-01T00:01:00Z', value: 2 },
        heldAt: new Date(Date.parse('2026-12-01T00:00:00Z') + i * 60_000).toISOString(),
        jump: 1,
        jumpUnit: 'kWh',
        allowed: 1,
        limitSource: 'entered',
      }));
      return json({ items, total: 60, page: 1, pageSize: 200 });
    });
    wrap(qc, <HeldEnergyPage />);
    await screen.findByRole('table', { name: WAITING });
    expect(rows(WAITING)).toHaveLength(51);
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(rows(WAITING)).toHaveLength(11));
  });

  it('says so when nothing is held', async () => {
    const { qc } = backend('engineer', nothing);
    wrap(qc, <HeldEnergyPage />);
    expect(await screen.findByText('No readings are waiting for review.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Decided' }));
    expect(await screen.findByText('No decisions yet.')).toBeInTheDocument();
  });

  it('shows the meter, one sentence and the readings, Wh and kWh apart', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await open('Packing Line');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Packing Line');
    expect(screen.getByText(/^The counter jumped by 498 kWh in 1 minute\./)).toHaveTextContent(
      'At most 125 kWh is possible with Max kW 5,000.',
    );
    expect(screen.getByText(/Counter values are in Wh\. The jump/)).toBeInTheDocument();
    const readings = screen.getByRole('table', { name: 'Counter readings around the jump' });
    expect(within(readings).getByText('Before the jump')).toBeInTheDocument();
    expect(within(readings).getByText('After the jump')).toBeInTheDocument();
    expect(within(readings).getByText('500,000 Wh')).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(screen.queryByText(/meter replaced/i)).toBeNull();
  });

  it('asks for a choice and a note, then confirms, before anything is sent', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await open();
    save();
    expect(screen.getByText('Choose accept or reject.')).toBeInTheDocument();
    expect(screen.getByText('Write a note saying why.')).toBeInTheDocument();
    radio(/^Reject/);
    note('   ');
    save();
    expect(screen.getByText('Choose which reading is wrong.')).toBeInTheDocument();
    radio(/^Accept/);
    note('ok');
    save();
    const dialog = screen.getByRole('dialog', { name: 'Accept this energy?' });
    expect(dialog).toHaveTextContent('9,000 kWh of Compressor Room will be added to the totals.');
    expect(dialog).toHaveTextContent('This decision is final.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
    expect(posts(calls)).toHaveLength(0);
  });

  it('accepts with the values shown and logs who and why', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await open();
    accept(' The press line ran. ');
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Saved. Totals are normally updated within about 15 minutes.',
    );
    expect(posts(calls)[0]!.body).toEqual({
      decision: 'accept',
      note: 'The press line ran.',
      previousValue: 120_000,
      currentValue: 129_000,
    });
    expect(screen.queryByRole('button', { name: 'Save decision' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decided' }));
    await screen.findByRole('table', { name: REVIEWED });
    await waitFor(() => expect(rows(REVIEWED)[1]).toHaveTextContent('The press line ran.'));
    expect(rows(REVIEWED)[1]).toHaveTextContent('Mock engineer');
    expect(rows(REVIEWED)[1]).toHaveTextContent('Accepted');
  });

  it('rejects the marked reading and says what else was closed', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <HeldEnergyPage />);
    await open('Packing Line');
    radio(/^Reject/);
    radio(/^After the jump/);
    note('Spike on the wire');
    send('Yes, reject');
    expect(await screen.findByRole('status')).toHaveTextContent(
      '1 other held reading used the same wrong reading and was closed with it.',
    );
    expect(posts(calls)[0]!.body).toMatchObject({
      decision: 'reject',
      wrongReading: 'current',
    });
    expect(screen.getByText(/Rejected \(the reading after the jump was wrong\)/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
    await waitFor(() => expect(rows(WAITING)).toHaveLength(5));
  });

  it('shows the reviewed states and links a reading held again', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Decided' }));
    const table = await screen.findByRole('table', { name: REVIEWED });
    expect(table).toHaveTextContent('Meter replaced');
    expect(table).toHaveTextContent('taking longer than expected');
    expect(table).toHaveTextContent('Accepted, but held again');
    const rejected = rows(REVIEWED).find((r) => r.textContent?.includes('Spike on the meter'))!;
    fireEvent.click(within(rejected).getByRole('button', { name: /^View / }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open the reading held again' }));
    expect(await screen.findByRole('form', { name: 'Decision' })).toBeInTheDocument();
    expect(screen.getByText(/^The counter jumped by 800 kWh/)).toBeInTheDocument();
  });

  it('keeps what was typed when the figures are being updated', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await open('Main Incomer');
    accept('Furnace start');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The energy figures are being updated. Nothing was saved; try again in a minute.',
    );
    expect(screen.getByLabelText(/Why\? \(required\)/)).toHaveValue('Furnace start');
    expect(screen.getByRole('button', { name: 'Save decision' })).toBeEnabled();
    send();
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
  });

  it('does not claim nothing was saved when the database drops', async () => {
    const { qc } = backend('engineer', failPost(503, 'Database unavailable'));
    wrap(qc, <HeldEnergyPage />);
    await open();
    accept();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('may or may not have been saved');
    expect(alert).not.toHaveTextContent(/nothing was saved/i);
    expect(screen.getByRole('button', { name: 'Save decision' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Check whether it was saved' }));
    expect(await screen.findByText(/it was not saved\. You can send it again/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save decision' })).toBeEnabled();
  });

  it('after a saved 500 it does not offer to send again until reloaded', async () => {
    const message = 'Your decision was saved, but it could not be shown. Reload the page.';
    const { qc } = backend('engineer', failPost(500, message));
    wrap(qc, <HeldEnergyPage />);
    await open();
    accept();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'Save decision' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload this reading' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save decision' })).toBeEnabled(),
    );
    expect(screen.getByLabelText(/Why\? \(required\)/)).toHaveValue('ok');
  });

  it.each([
    [409, 'The counter readings have changed since you opened this. Nothing was saved.'],
    [404, 'This reading is no longer waiting for review.'],
  ])('after a %i it offers only the way back to the list', async (status, message) => {
    const { qc } = backend('engineer', failPost(status, message));
    wrap(qc, <HeldEnergyPage />);
    await open();
    accept();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'Save decision' })).toBeDisabled();
    fireEvent.click(within(alert).getByRole('button', { name: 'Back to the list' }));
    expect(await screen.findByRole('table', { name: WAITING })).toBeInTheDocument();
  });

  it('says who already decided it, and links the decision on the next jump', async () => {
    const review = {
      id: '9',
      decision: 'reject',
      wrongReading: 'current',
      reviewedBy: 'sara',
      reviewedAt: '2026-12-24T09:32:00.000Z',
      note: 'Meter glitch',
      totals: { status: 'updated', expectedBy: null },
      heldAgainId: null,
      heldAgainOpen: false,
    };
    const { qc } = backend(
      'engineer',
      failPost(409, 'One of its two readings was rejected by sara.', {
        review,
        reviewedId: '5.1.2',
      }),
    );
    wrap(qc, <HeldEnergyPage />);
    await open();
    accept();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'One of its two readings was rejected by sara. Decided on 24 Dec 2026, 14:32:00.',
    );
    expect(screen.getByRole('button', { name: 'Open that decision' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save decision' })).toBeNull();
  });

  it('shows a 409 on opening a reading closed by its neighbour', async () => {
    const { qc } = backend('engineer', (method, path) =>
      method === 'GET' && path.startsWith('/energy-guard/held/')
        ? json(
            {
              message: 'One of its two readings was rejected by sara.',
              details: {
                reviewedId: '5.1.2',
                review: {
                  id: '9',
                  decision: 'reject',
                  wrongReading: 'current',
                  reviewedBy: 'sara',
                  reviewedAt: '2026-12-24T09:32:00.000Z',
                  note: 'x',
                  totals: { status: 'updated', expectedBy: null },
                  heldAgainId: null,
                  heldAgainOpen: false,
                },
              },
            },
            409,
          )
        : undefined,
    );
    wrap(qc, <HeldEnergyPage />);
    const table = await screen.findByRole('table', { name: WAITING });
    fireEvent.click(within(table).getAllByRole('button', { name: /^Review / })[0]!);
    expect(await screen.findByRole('alert')).toHaveTextContent('rejected by sara');
    expect(screen.queryByRole('form')).toBeNull();
  });

  it.each(['viewer', 'operator'] as const)('a %s reads but cannot decide', async (role) => {
    const { qc } = backend(role);
    wrap(qc, <HeldEnergyPage />);
    const table = await screen.findByRole('table', { name: WAITING });
    expect(within(table).queryByRole('button', { name: /^Review / })).toBeNull();
    await open();
    expect(screen.getByText('Only engineers and administrators can decide.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save decision' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('moves focus to the heading on open and back to the button on return', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyPage />);
    await open();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Review Compressor Room/),
    );
  });
});

describe('the note on a total', () => {
  const HOUR = 3_600_000;

  it('names what a total leaves out, with a link for people who may decide', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HeldEnergyNote from={Date.now() - 2 * HOUR} to={Date.now()} />);
    const p = await screen.findByTestId('held-note');
    expect(p).toHaveTextContent(
      /Energy held for review: 3 readings need review \([^0-9]*\)\. They are not counted\./,
    );
    expect(within(p).getByRole('link', { name: 'Review held readings' })).toHaveAttribute(
      'href',
      '/setup/held-energy',
    );
  });

  it('keeps to the meter of the total, and gives a viewer no link', async () => {
    const { qc } = backend('viewer');
    wrap(qc, <HeldEnergyNote deviceIds={['mtr-13']} />);
    const p = await screen.findByTestId('held-note');
    expect(p).toHaveTextContent('2 readings need review (Packing Line, 898 kWh)');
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
        <HeldEnergyNote deviceIds={['mtr-9']} />
        <HeldEnergyPage />
      </>,
    );
    await open('Old Compressor');
    accept();
    await waitFor(() =>
      expect(screen.getByTestId('held-note')).toHaveTextContent(
        '1 reviewed reading is not in the totals yet. Totals are normally updated within about 15 minutes.',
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
