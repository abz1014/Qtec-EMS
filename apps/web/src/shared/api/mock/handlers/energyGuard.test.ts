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

  const open1 = async (deviceName: string) =>
    (await list()).items.find((x) => x.deviceName === deviceName)!;
  const post = (id: string, body: unknown) => call('POST', `/energy-guard/held/${id}/review`, body);

  it('has samples that differ: limit sources, units, a long gap, a retired meter, the totals', async () => {
    const open = (await list()).items;
    expect(open).toHaveLength(4);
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
  });

  it('shows one with its readings and takes one decision per jump', async () => {
    const { id } = await open1('Compressor Room');
    HeldEnergyDetailSchema.parse(await call('GET', `/energy-guard/held/${id}`).json());

    const body = { decision: 'reject', wrongReading: 'current', note: 'spike' };
    const r = await post(id, body).json();
    expect(r.review).toMatchObject({
      reviewedBy: 'Mock engineer',
      totals: { status: 'pending' },
    });
    const again = post(id, body);
    expect(again.status).toBe(409);
    expect((await again.json()).details.review.reviewedBy).toBe('Mock engineer');
    expect((await list()).total).toBe(3);
    expect((await call('GET', '/energy-guard/reviews').json()).total).toBe(5);
  });

  it('answers 503 once on the busy sample, then saves', async () => {
    const { id } = await open1('Main Incomer');
    const ok = { decision: 'accept', note: 'n' };
    expect(post(id, ok).status).toBe(503);
    expect((await list()).total).toBe(4);
    expect(post(id, ok).status).toBe(200);
  });

  it("refuses viewers, operators, meter replacement and bad input with the API's texts", async () => {
    const { id } = await open1('Compressor Room');
    const ok = { decision: 'accept', note: 'n' };
    for (const role of ['viewer', 'operator']) {
      signIn(role);
      expect(post(id, ok).status).toBe(403);
    }
    signIn('admin');
    const empty = await post(id, { decision: 'accept', note: ' ' }).json();
    expect(empty.message).toBe('Write a note of 1 to 500 characters.');
    const replaced = post(id, { decision: 'meter_replaced', note: 'n' });
    expect(replaced.status).toBe(400);
    expect((await replaced.json()).message).toMatch(/cannot be recorded here yet/);
    expect(post('1.2.3', ok).status).toBe(404);
    expect(call('GET', '/energy-guard/held?page=0').status).toBe(400);
    expect((await list()).total).toBe(4);
  });
});
