import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockEnergyGuard } from '@/shared/api/mock/handlers/energyGuard';
import { HeldEnergyNote } from '@/shared/energyReview';
import { SetupHome } from '../v2/SetupHome/SetupHome';
import { backend, wrap, type Override } from '../testBackend';
import { HeldEnergyPage } from './HeldEnergyPage';

beforeEach(() => {
  localStorage.clear();
  resetMockEnergyGuard();
});
afterEach(() => vi.unstubAllGlobals());

const LINE = 'Could not check for held energy readings, so this total may leave energy out.';
/** What the API answers when its check for held readings runs out of time. */
const late = () =>
  new Response(JSON.stringify({ message: 'Could not check for held energy readings.' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });
const lateList: Override = (_m, path) => (path === '/energy-guard/held' ? late() : undefined);
const lateAll: Override = (_m, path) => (path.startsWith('/energy-guard/') ? late() : undefined);

describe('held readings that could not be checked in time (C-1)', () => {
  it.each([
    ['a dashboard card', { short: true }],
    ['the meter page', { deviceIds: ['mtr-13'] }],
    ['a trend', { deviceIds: ['mtr-13', 'mtr-9'], from: 0 }],
  ])('%s says "Could not check"', async (_name, props) => {
    wrap(backend('engineer', lateAll).qc, <HeldEnergyNote {...props} />);
    expect(await screen.findByTestId('held-note')).toHaveTextContent(LINE);
  });

  it('says it too when the decisions not yet counted could be read', async () => {
    wrap(backend('engineer', lateList).qc, <HeldEnergyNote />);
    const note = await screen.findByTestId('held-note');
    await waitFor(() => expect(note).toHaveTextContent(/counted yet|not in the totals/));
    expect(note).toHaveTextContent(LINE);
  });

  it('says it too when the waiting readings were read and the decisions were not', async () => {
    const lateLog: Override = (_m, path) => (path === '/energy-guard/reviews' ? late() : undefined);
    wrap(backend('engineer', lateLog).qc, <HeldEnergyNote />);
    const note = await screen.findByTestId('held-note');
    await waitFor(() => expect(note).toHaveTextContent(/review \(/));
    await waitFor(() => expect(note).toHaveTextContent(LINE));
  });

  it('the Held energy readings page does not say that none wait', async () => {
    wrap(backend('engineer', lateList).qc, <HeldEnergyPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the held readings.');
    expect(screen.queryByText('No readings are waiting for review.')).toBeNull();
  });

  it('the Decided tab does not say that there are no decisions', async () => {
    const lateLog: Override = (_m, path) => (path === '/energy-guard/reviews' ? late() : undefined);
    wrap(backend('engineer', lateLog).qc, <HeldEnergyPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Decided' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the decisions.');
    expect(screen.queryByText('No decisions yet.')).toBeNull();
  });

  it('Setup home leaves the count out', async () => {
    const { qc, calls } = backend('engineer', lateList);
    wrap(qc, <SetupHome />);
    await screen.findByRole('region', { name: 'More setup' });
    await waitFor(() => expect(calls.some((c) => c.path === '/energy-guard/held')).toBe(true));
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(screen.queryByText(/Nothing waiting|waiting for review/)).toBeNull();
  });
});
