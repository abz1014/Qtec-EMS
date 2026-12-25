import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeldEnergy, HeldEnergyDetail, HierarchyResponse } from '@qtech-ems/contracts';
import { AuthProvider } from '@/app/auth';
import { resetMockEnergyGuard } from '@/shared/api/mock/handlers/energyGuard';
import { HeldEnergyNote } from '@/shared/energyReview';
import { GadgetHeldNote } from '@/features/dashboards/v2/frame/heldNote';
import { backend, wrap, type Override } from '../testBackend';
import { HeldEnergyPage } from './HeldEnergyPage';
import { stayedUp, wrongLooking } from './wrongLooking';

beforeEach(() => {
  localStorage.clear();
  resetMockEnergyGuard();
});
afterEach(() => vi.unstubAllGlobals());

const T0 = Date.parse('2026-12-10T07:00:00Z');
const iso = (i: number) => new Date(T0 + i * 60_000).toISOString();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const readings = (values: number[], at: number, rejected: number[] = []) =>
  values.map((value, i) => ({
    time: iso(i),
    value,
    unit: 'Wh',
    role: i === at ? 'previous' : i === at + 1 ? 'current' : null,
    rejected: rejected.includes(i),
  })) as HeldEnergyDetail['readings'];

function item(over: Partial<HeldEnergy> = {}): HeldEnergy {
  return {
    id: '1.1.2',
    status: 'open',
    siteId: 'site1',
    siteName: 'Demo Plant',
    deviceId: 'mtr-1',
    deviceName: 'M1',
    deviceEnabled: true,
    retiredAt: null,
    tagKey: 'e_act_del',
    unit: 'Wh',
    previous: { time: iso(0), value: 1 },
    current: { time: iso(1), value: 101 },
    jump: 100,
    jumpUnit: 'kWh',
    allowed: 125,
    limit: 5000,
    limitUnit: 'kW',
    tolerance: 1.5,
    limitSource: 'entered',
    heldAt: null,
    review: null,
    ...over,
  };
}

describe('the mark, third round', () => {
  it('is nothing when the next reading falls below the earlier one', () => {
    expect(wrongLooking(readings([1000, 2000, 500_000, 0, 501_000, 502_000], 1))).toBeNull();
  });
  it('says nothing stayed up when the counter came down later', () => {
    expect(stayedUp(readings([1000, 500_000, 501_000, 3000], 0))).toBe(false);
  });
  it('ignores a rejected reading after the jump', () => {
    expect(stayedUp(readings([2000, 500_000, 501_000, 3000], 0, [3]))).toBe(true);
    expect(wrongLooking(readings([100, 0, 110, 50], 1, [3]))).toBe(1);
  });
});

const UNCLEAR = /It is not clear which reading is wrong/;
const STAYED =
  'The counter stayed at the new level after the jump. This can be real energy or a changed meter. Rejecting one reading will not remove it. If you are not sure, leave it waiting.';

function open(override: Override) {
  const { qc } = backend('engineer', override);
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/setup/held-energy?id=1.1.2']}>
        <AuthProvider>
          <HeldEnergyPage />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return screen.findByRole('table', { name: 'Counter readings around the jump' });
}
const detail =
  (values: number[], at: number, over: Partial<HeldEnergy> = {}): Override =>
  (method, path) => {
    if (method !== 'GET' || !path.startsWith('/energy-guard/held/')) return undefined;
    const r = readings(values, at);
    const pick = (i: number) => ({ time: r[i]!.time, value: r[i]!.value });
    return json({ ...item({ previous: pick(at), current: pick(at + 1), ...over }), readings: r });
  };

describe('the detail, third round', () => {
  it('says only that the counter stayed up', async () => {
    await open(detail([2000, 500_000, 501_000], 0));
    expect(screen.getByText(STAYED)).toBeInTheDocument();
    expect(screen.queryByText(UNCLEAR)).toBeNull();
  });
  it('marks and says nothing on a decided reading', async () => {
    const table = await open(
      detail([100, 0, 110], 1, {
        status: 'reviewed',
        review: {
          id: '1',
          decision: 'accept',
          wrongReading: null,
          reviewedBy: 'sara',
          reviewedAt: iso(9),
          note: 'x',
          totals: { status: 'updated', expectedBy: null },
          heldAgainId: null,
          heldAgainOpen: false,
        },
      }),
    );
    expect(table.querySelector('.hr-odd')).toBeNull();
    expect(screen.queryByText(UNCLEAR)).toBeNull();
    expect(screen.queryByText(/stayed at the new level|counter dropped here/)).toBeNull();
  });

  const failThenDetail =
    (status: number, message: string): Override =>
    (method, path, body, headers, url) =>
      method === 'POST'
        ? json({ message }, status)
        : detail([1, 101], 0)(method, path, body, headers, url);
  async function accept() {
    fireEvent.click(screen.getByRole('radio', { name: /^Accept/ }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decision' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, accept' }));
    return screen.findByRole('alert');
  }

  it('says who can decide on a 403', async () => {
    await open(failThenDetail(403, 'Insufficient role'));
    expect(await accept()).toHaveTextContent('Only engineers and administrators can decide.');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Insufficient role');
  });
  it.each([
    [503, 'Database unavailable', 'Check whether it was saved'],
    [500, 'Internal server error', 'Reload this reading'],
  ])('moves to the message after the check that follows a %i', async (status, message, button) => {
    await open(failThenDetail(status, message));
    const alert = await accept();
    screen.getByRole('button', { name: button }).focus();
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(await screen.findByText(/it was not saved\. You can send it again/)).toBeVisible();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(alert).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save decision' })).toBeEnabled();
  });
  it('moves to the decision when the check finds it was saved', async () => {
    let posted = false;
    await open((method, path, body, headers, url) => {
      if (method === 'POST') {
        posted = true;
        return json({ message: 'Internal server error' }, 500);
      }
      const review = {
        id: '1',
        decision: 'accept',
        wrongReading: null,
        reviewedBy: 'sara',
        reviewedAt: iso(9),
        note: 'ok',
        totals: { status: 'updated', expectedBy: null },
        heldAgainId: null,
        heldAgainOpen: false,
      } as const;
      return detail([1, 101], 0, posted ? { status: 'reviewed', review } : {})(
        method,
        path,
        body,
        headers,
        url,
      );
    });
    await accept();
    fireEvent.click(screen.getByRole('button', { name: 'Reload this reading' }));
    const decided = await screen.findByRole('heading', { name: 'Decision' });
    await waitFor(() => expect(decided.parentElement).toHaveFocus());
  });
});

/* ---------- the notes ---------- */

const tree = {
  siteId: 'site1',
  revision: 1,
  nodes: [
    { id: 'root', parentId: null, deviceId: 'main' },
    { id: 'a', parentId: 'root', deviceId: 'sub' },
    { id: 'b', parentId: 'root', deviceId: 'off' },
  ],
  unassigned: [{ id: 'loose', name: 'Loose' }],
  retired: [],
} as unknown as HierarchyResponse;
const lists =
  (items: HeldEnergy[], reviews: HeldEnergy[] = []): Override =>
  (_m, path) => {
    if (path !== '/energy-guard/held' && path !== '/energy-guard/reviews') return undefined;
    const all = path.endsWith('reviews') ? reviews : items;
    return json({ items: all, total: all.length, page: 1, pageSize: 200 });
  };
async function card(items: HeldEnergy[], maximized: boolean) {
  const { qc } = backend('engineer', lists(items));
  wrap(
    qc,
    <GadgetHeldNote
      g={{ id: 'g', type: 'ranking', title: 'T', sources: [] } as never}
      period="last_7d"
      cut={null}
      now={T0 + 3_600_000}
      maximized={maximized}
      hierarchy={tree}
      sources={{ deviceIds: ['main'], groups: null }}
    />,
  );
  await new Promise((r) => setTimeout(r, 50));
  await waitFor(() => expect(qc.isFetching()).toBe(0));
}
const note = () => screen.queryByTestId('held-note');
const loose = item({ id: '1', deviceId: 'loose', deviceName: 'Loose' });

describe('whole-site notes, third round', () => {
  it.each([false, true])('leaves out a meter outside the hierarchy (large: %s)', async (large) => {
    await card([loose], large);
    expect(note()).toBeNull();
  });
  it('calls a meter in the tree below, and a switched-off one not', async () => {
    await card(
      [
        item({ id: '2', deviceId: 'sub', deviceName: 'Sub' }),
        item({ id: '3', deviceId: 'off', deviceName: 'Off', deviceEnabled: false }),
        loose,
      ],
      true,
    );
    expect(note()).toHaveTextContent('1 reading needs review (Off). It is not counted.');
    expect(note()).toHaveTextContent('below the main meter (Sub)');
    expect(note()).not.toHaveTextContent('Loose');
  });
  it('speaks of decisions in the long note too', async () => {
    const late = (id: string) =>
      item({
        id,
        status: 'reviewed',
        review: {
          id,
          decision: 'accept',
          wrongReading: null,
          reviewedBy: 's',
          reviewedAt: iso(9),
          note: 'x',
          totals: { status: 'late', expectedBy: null },
          heldAgainId: null,
          heldAgainOpen: false,
        },
      });
    const { qc } = backend('engineer', lists([], [late('1'), late('2')]));
    wrap(qc, <HeldEnergyNote />);
    expect(await screen.findByTestId('held-note')).toHaveTextContent(
      '2 decisions are not in the totals yet.',
    );
    expect(within(screen.getByTestId('held-note')).queryByText(/reviewed reading/)).toBeNull();
  });
});
