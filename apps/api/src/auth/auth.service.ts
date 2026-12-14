import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  SessionRecord,
  SessionRepository,
  UserRecord,
  UserRepository,
} from '../app-db/app.repositories';
import { SecurityRepository } from '../app-db/security.repositories';
import { AppConfig, DEFAULT_SESSION_ABSOLUTE_MS, DEFAULT_SESSION_IDLE_MS } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { LoginLimiter } from './login-limiter';
import { PasswordPolicyService } from './password-policy.service';
import { PasswordService } from './password.service';

/** Defaults of the account lockout; the `lockout_threshold` and `lockout_minutes` settings (B4.3a) override them. */
export const MAX_FAILURES = 5;
export const LOCK_MS = 15 * 60_000;
export const IDLE_MS = DEFAULT_SESSION_IDLE_MS;
export const ABSOLUTE_MS = DEFAULT_SESSION_ABSOLUTE_MS;
/** Expired session rows are purged this often. */
export const PURGE_EVERY_MS = 3_600_000;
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
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Auth');
  readonly limiter: LoginLimiter;
  private purgeTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly passwords: PasswordService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SystemSettingsService,
    private readonly policy: PasswordPolicyService,
    security: SecurityRepository,
  ) {
    this.limiter = new LoginLimiter(20, 15 * 60_000, security, this.log);
  }

  /** Account lockout from the settings (60 s cache, a save applies at once); the defaults when unreadable. */
  private async lockout(): Promise<{ maxFailures: number; lockMs: number }> {
    try {
      const [maxFailures, minutes] = await Promise.all([
        this.settings.get('lockout_threshold'),
        this.settings.get('lockout_minutes'),
      ]);
      return { maxFailures, lockMs: minutes * 60_000 };
    } catch (err) {
      this.log.warn(`lockout settings unreadable, using the defaults: ${(err as Error).message}`);
      return { maxFailures: MAX_FAILURES, lockMs: LOCK_MS };
    }
  }

  /** The idle limit of this install (SESSION_IDLE_MINUTES), in ms. The admin setting may only shorten it. */
  get idleMs(): number {
    return this.config.sessionIdleMs ?? IDLE_MS;
  }

  /**
   * Idle timeout in ms (sliding): the `session_idle_minutes` setting (B4.3a) when set, capped at the env limit, else
   * the env limit. Read through the 60 s cache of the settings, which a save invalidates at once.
   */
  async effectiveIdleMs(): Promise<number> {
    try {
      const minutes = await this.settings.get('session_idle_minutes');
      return minutes === null ? this.idleMs : Math.min(minutes * 60_000, this.idleMs);
    } catch (err) {
      this.log.warn(`idle setting unreadable, using the env limit: ${(err as Error).message}`);
      return this.idleMs;
    }
  }

  /** Absolute session lifetime in ms. */
  get absoluteMs(): number {
    return this.config.sessionAbsoluteMs ?? ABSOLUTE_MS;
  }

  onModuleInit(): void {
    this.purgeTimer = setInterval(() => void this.purgeExpired(), PURGE_EVERY_MS);
    this.purgeTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.purgeTimer);
  }

  /** Delete session rows that can no longer authenticate anyone. */
  async purgeExpired(): Promise<number> {
    try {
      void this.limiter.purge();
      return await this.sessions.deleteExpired(new Date());
    } catch (err) {
      this.log.warn(`session purge failed: ${(err as Error).message}`);
      return 0;
    }
  }

  async login(
    username: string,
    password: string,
    ip: string | null,
    userAgent: string | null,
  ): Promise<LoginResult> {
    const ipKey = ip ?? 'unknown';
    await this.limiter.hydrate(ipKey); // after a restart: the failures stored before it
    if (this.limiter.isBlocked(ipKey)) return { ok: false, reason: 'throttled' };
    // Charge the attempt up front so a burst of parallel guesses counts as it arrives; a successful
    // login refunds it below.
    this.limiter.recordFailure(ipKey);
    await this.limiter.persistFailure(ipKey);

    const user = await this.users.findByUsername(username);
    if (!user) {
      await this.passwords.verifyDummy(password);
      return { ok: false, reason: 'invalid' };
    }

    const now = new Date();
    if (user.lockedUntil) {
      if (user.lockedUntil > now) {
        await this.passwords.verifyDummy(password);
        return { ok: false, reason: 'locked', user };
      }
      await this.users.recordSuccess(user.id); // lock expired: start counting from zero
    }

    const good = await this.passwords.verify(user.passwordHash, password);
    if (!good) {
      // The increment and the lock decision are one atomic statement, so parallel guesses cannot
      // all read "0 failures" and slip past the threshold.
      const { maxFailures, lockMs } = await this.lockout();
      const count = await this.users.recordFailure(
        user.id,
        new Date(Date.now() + lockMs),
        maxFailures,
      );
      const lockedNow = count >= maxFailures;
      if (lockedNow) this.log.warn(`account "${user.username}" locked after repeated failures`);
      return { ok: false, reason: 'invalid', user, lockedNow };
    }
    // Disabled accounts get the same answer as a wrong password.
    if (user.disabled) return { ok: false, reason: 'disabled', user };

    await this.users.recordSuccess(user.id);
    this.limiter.clear(ipKey);
    await this.limiter.persistClear(ipKey);
    return { ok: true, ...(await this.openSession(user, ip, userAgent, now)) };
  }

  private async openSession(
    user: UserRecord,
    ip: string | null,
    userAgent: string | null,
    now: Date,
  ): Promise<{ token: string; user: UserRecord; session: SessionRecord }> {
    const token = randomBytes(32).toString('base64url');
    const session = await this.sessions.create({
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt: new Date(now.getTime() + Math.min(await this.effectiveIdleMs(), this.absoluteMs)),
      ip,
      userAgent: userAgent?.slice(0, 300) ?? null,
    });
    return { token, user, session };
  }

  /**
   * Resolve a cookie token to user + session, sliding the idle timeout. Null when invalid.
   * `background` (an automatic poll, not a person) still validates and enforces expiry but does not slide
   * the idle timer, so an open dashboard cannot keep a session alive for ever.
   */
  async authenticate(token: string | undefined, background = false): Promise<AuthContext | null> {
    const ctx = await this.resolve(token);
    if (!ctx) return null;
    if (background) return ctx;
    const now = Date.now();
    if (now - ctx.session.lastSeenAt.getTime() >= TOUCH_EVERY_MS) {
      const expires = Math.min(
        now + (await this.effectiveIdleMs()),
        ctx.session.createdAt.getTime() + this.absoluteMs,
      );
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
    if (session.createdAt.getTime() + this.absoluteMs <= now) return null;
    // The idle setting applies to sessions that are already open: `last_seen_at` is refreshed at most every
    // TOUCH_EVERY_MS, so a session ends at most that much late.
    if (session.lastSeenAt.getTime() + (await this.effectiveIdleMs()) <= now) return null;
    const user = await this.users.findById(session.userId);
    if (!user || user.disabled) return null;
    return { user, session };
  }

  logout(sessionId: string): Promise<boolean> {
    return this.sessions.delete(sessionId);
  }

  /**
   * Self-service password change: needs the current password. Every session of the user is revoked
   * (including this one) and a fresh session token is issued, so a token that leaked before the
   * change is dead and the caller keeps working with the new one. 'bad_current' when the current
   * password is wrong.
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    ip: string | null,
    userAgent: string | null,
  ): Promise<{ ok: true; token: string; session: SessionRecord } | { ok: false }> {
    const user = await this.users.findById(userId);
    if (!user) return { ok: false };
    // A stolen session must not be a free oracle for the current password: wrong guesses count
    // against the same lockout as login, and a locked account cannot change its password.
    if (user.lockedUntil && user.lockedUntil > new Date()) return { ok: false };
    if (!(await this.passwords.verify(user.passwordHash, currentPassword))) {
      const { maxFailures, lockMs } = await this.lockout();
      await this.users.recordFailure(user.id, new Date(Date.now() + lockMs), maxFailures);
      return { ok: false };
    }
    // after the current password is proven (no oracle): length, deny list and reuse; throws 400 with the reason
    await this.policy.assertAllowed(newPassword, user);
    const newHash = await this.passwords.hash(newPassword);
    await this.users.setPassword(userId, newHash);
    await this.policy.remember(userId, newHash);
    await this.sessions.deleteForUser(userId);
    const { token, session } = await this.openSession(user, ip, userAgent, new Date());
    return { ok: true, token, session };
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
