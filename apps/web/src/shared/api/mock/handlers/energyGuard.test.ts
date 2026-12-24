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

  it('lists, shows one with its readings and takes one decision per jump', async () => {
    const open = await list();
    expect(open.total).toBe(2);
    const { id } = open.items[0]!;
    HeldEnergyDetailSchema.parse(await call('GET', `/energy-guard/held/${id}`).json());

    const body = { decision: 'reject', wrongReading: 'current', note: 'spike' };
    const r = await call('POST', `/energy-guard/held/${id}/review`, body).json();
    expect(r.review).toMatchObject({ reviewedBy: 'engineer', totals: { status: 'pending' } });
    const again = call('POST', `/energy-guard/held/${id}/review`, body);
    expect(again.status).toBe(409);
    expect((await again.json()).details.review.reviewedBy).toBe('engineer');
    expect((await list()).total).toBe(1);
    expect((await list('?status=reviewed')).total).toBe(1);
    expect((await call('GET', '/energy-guard/reviews').json()).total).toBe(1);
  });

  it('refuses viewers and operators, bad input and unknown ids', async () => {
    const { id } = (await list()).items[0]!;
    const ok = { decision: 'accept', note: 'n' };
    for (const role of ['viewer', 'operator']) {
      signIn(role);
      expect(call('POST', `/energy-guard/held/${id}/review`, ok).status).toBe(403);
    }
    signIn('admin');
    const empty = { decision: 'accept', note: ' ' };
    expect(call('POST', `/energy-guard/held/${id}/review`, empty).status).toBe(400);
    expect(call('POST', '/energy-guard/held/1.2.3/review', ok).status).toBe(404);
    expect(call('GET', '/energy-guard/held?page=0').status).toBe(400);
    expect((await list()).total).toBe(2);
  });
});
