import type { SessionRepository, UserRepository } from '../app-db/app.repositories';
import { AuthService } from './auth.service';

/** What waits for a new session's first use runs once, and is dropped after a minute. */
describe('AuthService.onFirstUse', () => {
  const now = new Date();
  const session = {
    userId: 'u1',
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(+now + 3_600_000),
  };
  const make = () =>
    new AuthService(
      { findById: async () => ({ id: 'u1', disabled: false }) } as unknown as UserRepository,
      { findByTokenHash: async () => session } as unknown as SessionRepository,
      {} as never,
      { sessionIdleMs: 3_600_000 } as never,
      { get: async () => null } as never,
      {} as never,
      {} as never,
    );

  afterEach(() => jest.useRealTimers());

  it('runs at the first use only', async () => {
    const svc = make();
    const fn = jest.fn();
    svc.onFirstUse('tok', fn);
    expect(fn).not.toHaveBeenCalled();
    await svc.authenticate('tok', true);
    await svc.authenticate('tok', true);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('is dropped when the session is not used within a minute', async () => {
    jest.useFakeTimers({ now });
    const svc = make();
    const fn = jest.fn();
    svc.onFirstUse('tok', fn);
    jest.advanceTimersByTime(60_001);
    await svc.authenticate('tok', true);
    expect(fn).not.toHaveBeenCalled();
  });
});
