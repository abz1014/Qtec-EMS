import { beforeEach, describe, expect, it } from 'vitest';
import { HeldEnergyDetailSchema, HeldEnergyPageSchema } from '@qtech-ems/contracts';
import { authHandler, MOCK_PASSWORD } from './auth';
import { energyGuardHandler, resetMockEnergyGuard } from './energyGuard';

const call = (method: string, path: string, body?: unknown) => {
  const url = new URL(`http://x/api/v1${path}`);
  return energyGuardHandler({
    path: url.pathname.replace('/api/v1', ''),
    method,
    body,
    headers: new Headers(),
    url,
  }) as Response;
};
const signIn = (username: string) =>
  authHandler({
    path: '/auth/login',
    method: 'POST',
    body: { username, password: MOCK_PASSWORD },
    headers: new Headers(),
    url: new URL('http://x/api/v1/auth/login'),
  });
const list = async (q = '') =>
  HeldEnergyPageSchema.parse(await call('GET', `/energy-guard/held${q}`).json());

describe('mock energy guard', () => {
  beforeEach(() => {
    resetMockEnergyGuard();
    signIn('engineer');
  });

  const seen = (x: { previous: { value: number }; current: { value: number } }) => ({
    previousValue: x.previous.value,
    currentValue: x.current.value,
  });
  const open1 = async (deviceName: string) =>
    (await list()).items.find((x) => x.deviceName === deviceName)!;
  const post = (id: string, body: unknown) => call('POST', `/energy-guard/held/${id}/review`, body);

  it('has samples that differ: limit sources, units, a long gap, a retired meter, the totals', async () => {
    const open = (await list()).items;
    expect(open).toHaveLength(6);
    const wh = open.find((x) => x.unit === 'Wh' && x.previous.value === 2000)!;
    expect(wh).toMatchObject({ current: { value: 500_000 }, jump: 498, jumpUnit: 'kWh' });
    expect(new Set(open.map((x) => x.limitSource))).toEqual(
      new Set(['entered', 'derived', 'default']),
    );
    expect(open.some((x) => x.jumpUnit === 'kvarh' && !x.deviceEnabled && x.retiredAt)).toBe(true);
    const done = (await list('?status=reviewed')).items;
    expect(done.map((x) => x.review!.totals.status).sort()).toEqual([
      'held_again',
      'late',
      'unchanged',
      'updated',
    ]);
    const rejected = done.find((x) => x.review!.decision === 'reject')!;
    expect(open.map((x) => x.id)).toContain(rejected.review!.heldAgainId);
    expect(rejected.review!.heldAgainOpen).toBe(true);
    expect(done.some((x) => x.limitSource === null && x.heldAt === null)).toBe(true);
  });

  it('shows one with its readings and takes one decision per jump', async () => {
    const item = await open1('Compressor Room');
    const { id } = item;
    HeldEnergyDetailSchema.parse(await call('GET', `/energy-guard/held/${id}`).json());

    const body = {
      decision: 'reject',
      wrongReading: 'current',
      note: 'spike',
      ...seen(item),
    };
    const changed = post(id, { ...body, currentValue: 1 });
    expect(changed.status).toBe(409);
    expect((await changed.json()).message).toMatch(/readings have changed/);
    const r = await post(id, body).json();
    expect(r.review).toMatchObject({
      reviewedBy: 'Mock engineer',
      totals: { status: 'pending' },
    });
    const again = post(id, body);
    expect(again.status).toBe(409);
    expect((await again.json()).message).toBe('Already rejected by Mock engineer.');
    expect((await list()).total).toBe(5);
    expect((await call('GET', '/energy-guard/reviews').json()).total).toBe(5);
  });

  it('answers 503 once on the busy sample, then saves', async () => {
    const item = await open1('Main Incomer');
    const { id } = item;
    const ok = { decision: 'accept', note: 'n', ...seen(item) };
    expect(post(id, ok).status).toBe(503);
    expect((await list()).total).toBe(6);
    expect(post(id, ok).status).toBe(200);
  });

  it("refuses viewers, operators, meter replacement and bad input with the API's texts", async () => {
    const item = await open1('Compressor Room');
    const { id } = item;
    const ok = { decision: 'accept', note: 'n', ...seen(item) };
    for (const role of ['viewer', 'operator']) {
      signIn(role);
      expect(post(id, ok).status).toBe(403);
    }
    signIn('admin');
    const empty = await post(id, { ...ok, note: ' ' }).json();
    expect(empty.message).toBe('Write a note of 1 to 500 characters.');
    const replaced = post(id, { decision: 'meter_replaced', note: 'n' });
    expect(replaced.status).toBe(400);
    expect((await replaced.json()).message).toMatch(/cannot be recorded here yet/);
    expect(post('1.2.3', ok).status).toBe(404);
    expect(call('GET', '/energy-guard/held?page=0').status).toBe(400);
    expect((await list()).total).toBe(6);
  });

  it('closes the jump next to a rejected reading and explains it', async () => {
    const jumps = (await list('?deviceId=mtr-13')).items;
    const later = jumps[0]!;
    const earlier = jumps[1]!;
    const r = await post(earlier.id, {
      decision: 'reject',
      wrongReading: 'current',
      note: 'spike',
      ...seen(earlier),
    }).json();
    expect(r.alsoClosed).toEqual([later.id]);
    expect((await list('?deviceId=mtr-13')).total).toBe(0);
    for (const res of [
      call('GET', `/energy-guard/held/${later.id}`),
      post(later.id, { decision: 'accept', note: 'n', ...seen(later) }),
    ]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        message: 'One of its two readings was rejected by Mock engineer.',
        details: { reviewedId: earlier.id },
      });
    }
  });
});
