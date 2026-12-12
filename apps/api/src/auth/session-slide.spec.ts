import type { SessionRecord, SessionRepository, UserRepository } from '../app-db/app.repositories';
import { AuthService, hashToken } from './auth.service';

/**
 * K4: which calls keep a session alive? A user REST call goes through `authenticate` and slides the idle timer.
 * An automatic poll (`background`) and the live stream (`isValid`) do not. So the kiosk page sends a /auth/me
 * heartbeat (a normal call) every 4 minutes.
 */
describe('session sliding (kiosk idle path)', () => {
  const token = 'tok';
  const now = Date.now();
  const session: SessionRecord = {
    id: 's1',
    tokenHash: hashToken(token),
    userId: 'u1',
    createdAt: new Date(now - 3_600_000),
    lastSeenAt: new Date(now - 10 * 60_000),
    expiresAt: new Date(now + 3_600_000),
    ip: null,
    userAgent: null,
  };
  const touch = jest.fn(async () => true);
  const sessions = { findByTokenHash: async () => session, touch } as unknown as SessionRepository;
  const users = {
    findById: async () => ({ id: 'u1', disabled: false }),
  } as unknown as UserRepository;
  const settings = { get: async () => null };
  const config = { sessionIdleMs: 12 * 3_600_000 };
  const svc = new AuthService(
    users,
    sessions,
    {} as never,
    config as never,
    settings as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => touch.mockClear());

  it('a REST call (authenticate) slides the idle timer', async () => {
    expect(await svc.authenticate(token)).not.toBeNull();
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it('a background call is validated but does not slide it', async () => {
    expect(await svc.authenticate(token, true)).not.toBeNull();
    expect(touch).not.toHaveBeenCalled();
  });

  it('the live stream re-check (isValid) does not slide it', async () => {
    expect(await svc.isValid(session.tokenHash)).toBe(true);
    expect(touch).not.toHaveBeenCalled();
  });
});
