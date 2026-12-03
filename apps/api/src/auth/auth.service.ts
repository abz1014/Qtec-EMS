import { createHash, randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  SessionRecord,
  SessionRepository,
  UserRecord,
  UserRepository,
} from '../app-db/app.repositories';
import { LoginLimiter } from './login-limiter';
import { PasswordService } from './password.service';

export const MAX_FAILURES = 5;
export const LOCK_MS = 15 * 60_000;
export const IDLE_MS = 12 * 3_600_000;
export const ABSOLUTE_MS = 7 * 24 * 3_600_000;
/** last_seen_at is refreshed at most this often (limits write load). */
const TOUCH_EVERY_MS = 60_000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface AuthContext {
  user: UserRecord;
  session: SessionRecord;
}

export type LoginResult =
  | { ok: true; token: string; user: UserRecord; session: SessionRecord }
  | {
      ok: false;
      reason: 'invalid' | 'locked' | 'throttled' | 'disabled';
      user?: UserRecord;
      /** True when this very failure triggered the lockout. */
      lockedNow?: boolean;
    };

/** Local-account authentication with opaque server-side sessions (AD-A3). */
@Injectable()
export class AuthService {
  private readonly log = new Logger('Auth');
  readonly limiter = new LoginLimiter();

  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly passwords: PasswordService,
  ) {}

  async login(
    username: string,
    password: string,
    ip: string | null,
    userAgent: string | null,
  ): Promise<LoginResult> {
    const ipKey = ip ?? 'unknown';
    if (this.limiter.isBlocked(ipKey)) return { ok: false, reason: 'throttled' };

    const user = await this.users.findByUsername(username);
    if (!user) {
      await this.passwords.verifyDummy(password);
      this.limiter.recordFailure(ipKey);
      return { ok: false, reason: 'invalid' };
    }

    const now = new Date();
    let failedCount = user.failedCount;
    if (user.lockedUntil) {
      if (user.lockedUntil > now) {
        await this.passwords.verifyDummy(password);
        this.limiter.recordFailure(ipKey);
        return { ok: false, reason: 'locked', user };
      }
      await this.users.recordSuccess(user.id); // lock expired: start counting from zero
      failedCount = 0;
    }

    const good = await this.passwords.verify(user.passwordHash, password);
    if (!good) {
      this.limiter.recordFailure(ipKey);
      const lockUntil = failedCount + 1 >= MAX_FAILURES ? new Date(Date.now() + LOCK_MS) : null;
      await this.users.recordFailure(user.id, lockUntil);
      if (lockUntil) this.log.warn(`account "${user.username}" locked after repeated failures`);
      return { ok: false, reason: 'invalid', user, lockedNow: lockUntil !== null };
    }
    // Disabled accounts get the same answer as a wrong password.
    if (user.disabled) return { ok: false, reason: 'disabled', user };

    await this.users.recordSuccess(user.id);
    this.limiter.clear(ipKey);
    const token = randomBytes(32).toString('base64url');
    const session = await this.sessions.create({
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt: new Date(now.getTime() + IDLE_MS),
      ip,
      userAgent: userAgent?.slice(0, 300) ?? null,
    });
    return { ok: true, token, user, session };
  }

  /** Resolve a cookie token to user + session, sliding the idle timeout. Null when invalid. */
  async authenticate(token: string | undefined): Promise<AuthContext | null> {
    const ctx = await this.resolve(token);
    if (!ctx) return null;
    const now = Date.now();
    if (now - ctx.session.lastSeenAt.getTime() >= TOUCH_EVERY_MS) {
      const expires = Math.min(now + IDLE_MS, ctx.session.createdAt.getTime() + ABSOLUTE_MS);
      await this.sessions.touch(ctx.session.id, new Date(now), new Date(expires));
    }
    return ctx;
  }

  /** Is this session still valid? Does not extend it (used by SSE revalidation). */
  async isValid(tokenHash: string): Promise<boolean> {
    return (await this.resolveHash(tokenHash)) !== null;
  }

  private resolve(token: string | undefined): Promise<AuthContext | null> {
    if (!token || token.length > 200) return Promise.resolve(null);
    return this.resolveHash(hashToken(token));
  }

  private async resolveHash(tokenHash: string): Promise<AuthContext | null> {
    const session = await this.sessions.findByTokenHash(tokenHash);
    if (!session) return null;
    const now = Date.now();
    if (session.expiresAt.getTime() <= now) return null;
    if (session.createdAt.getTime() + ABSOLUTE_MS <= now) return null;
    const user = await this.users.findById(session.userId);
    if (!user || user.disabled) return null;
    return { user, session };
  }

  logout(sessionId: string): Promise<boolean> {
    return this.sessions.delete(sessionId);
  }

  /**
   * Self-service password change: needs the current password, revokes every other session of the
   * user (the current one stays). 'bad_current' when the current password is wrong.
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    keepSessionId: string | undefined,
  ): Promise<'ok' | 'bad_current'> {
    const user = await this.users.findById(userId);
    if (!user || !(await this.passwords.verify(user.passwordHash, currentPassword))) {
      return 'bad_current';
    }
    await this.users.setPassword(userId, await this.passwords.hash(newPassword));
    for (const s of await this.sessions.listForUser(userId, new Date())) {
      if (s.id !== keepSessionId) await this.sessions.delete(s.id);
    }
    return 'ok';
  }

  listSessions(userId: string): Promise<SessionRecord[]> {
    return this.sessions.listForUser(userId, new Date());
  }

  /** Revoke one of the user's own sessions. False when it is not theirs. */
  async revokeOwn(userId: string, sessionId: string): Promise<boolean> {
    const mine = await this.sessions.listForUser(userId, new Date());
    if (!mine.some((s) => s.id === sessionId)) return false;
    return this.sessions.delete(sessionId);
  }
}
