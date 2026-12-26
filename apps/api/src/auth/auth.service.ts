import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  AuditEvent,
  NewSession,
  SessionRecord,
  SessionRepository,
  UserRecord,
  UserRepository,
} from '../app-db/app.repositories';
import { SecurityRepository } from '../app-db/security.repositories';
import { AppConfig, DEFAULT_SESSION_ABSOLUTE_MS, DEFAULT_SESSION_IDLE_MS } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { AttemptGate } from './attempt-gate';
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
/** How long `onFirstUse` waits: by then the timed check of open streams has run anyway. */
const FIRST_USE_WAIT_MS = 60_000;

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
      /** `changed`: the password was right, but the account changed before the session could be opened. */
      reason: 'invalid' | 'locked' | 'throttled' | 'disabled' | 'changed';
      user?: UserRecord;
      /** True when this very failure triggered the lockout. */
      lockedNow?: boolean;
    };

export type ChangePasswordResult =
  | { ok: true; token: string; session: SessionRecord }
  | { ok: false; reason: 'throttled' | 'changed' }
  | { ok: false; reason: 'bad_current'; user?: UserRecord; locked?: boolean };

/** Local-account authentication with opaque server-side sessions (AD-A3). */
@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Auth');
  readonly limiter: LoginLimiter;
  private readonly gate = new AttemptGate();
  /** Work that waits for a new session's first use, by token hash; an entry lives a minute at most. */
  private readonly firstUse = new Map<string, () => void>();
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

  /** Runs `fn` once, when a request (or the live stream) first presents this session. */
  onFirstUse(token: string, fn: () => void): void {
    const hash = hashToken(token);
    const drop = setTimeout(() => this.firstUse.delete(hash), FIRST_USE_WAIT_MS);
    drop.unref();
    this.firstUse.set(hash, () => {
      clearTimeout(drop);
      this.firstUse.delete(hash);
      try {
        fn();
      } catch (err) {
        this.log.warn(`first use of a session: ${(err as Error).message}`);
      }
    });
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

  /** This account's turn to have a password checked; refused while it is locked. */
  private async turn(userId: string, meanwhile?: () => Promise<void>) {
    const { maxFailures } = await this.lockout();
    return this.gate.enter(
      userId,
      async () => {
        let user = await this.users.findById(userId);
        const now = new Date();
        if (user?.lockedUntil && user.lockedUntil <= now) {
          await this.users.clearExpiredLock(userId, now); // lock expired: start counting from zero
          user = await this.users.findById(userId);
        }
        if (!user) return null;
        if (user.lockedUntil) return { value: user, refused: true as const };
        return { value: user, left: maxFailures - user.failedCount };
      },
      meanwhile,
    );
  }

  /** Counts a wrong password. The increment and the lock decision are one atomic statement. */
  private async countFailure(user: UserRecord): Promise<boolean> {
    const { maxFailures, lockMs } = await this.lockout();
    const count = await this.users.recordFailure(
      user.id,
      new Date(Date.now() + lockMs),
      maxFailures,
    );
    const lockedNow = count >= maxFailures;
    if (lockedNow) this.log.warn(`account "${user.username}" locked after repeated failures`);
    return lockedNow;
  }

  /** Counts one attempt against the key; its time, or null when the key has no tries left. */
  private async charge(ipKey: string): Promise<number | null> {
    await this.limiter.hydrate(ipKey); // after a restart: the failures stored before it
    if (this.limiter.isBlocked(ipKey)) return null;
    // Charge the attempt up front so a burst of parallel guesses counts as it arrives; a right
    // password refunds it.
    const at = Date.now();
    this.limiter.recordFailure(ipKey, at);
    await this.limiter.persistFailure(ipKey, at);
    return at;
  }

  private async refund(ipKey: string): Promise<void> {
    this.limiter.clear(ipKey);
    await this.limiter.persistClear(ipKey);
  }

  async login(
    username: string,
    password: string,
    ip: string | null,
    userAgent: string | null,
  ): Promise<LoginResult> {
    const ipKey = ip ?? 'unknown';
    const charged = await this.charge(ipKey);
    if (charged === null) return { ok: false, reason: 'throttled' };

    // taken before the password is checked: a revocation after this refuses the session
    const mark = this.users.revocationMark();
    let turn;
    try {
      // a name the database cannot store is nobody's name, not a database that is away
      const found = username.includes('\u0000') ? null : await this.users.findByUsername(username);
      turn = found ? await this.turn(found.id, () => this.passwords.verifyDummy(password)) : null;
    } catch (err) {
      // no password was checked (the database is away): this one attempt is not held against the address. Its stored
      // row, if it could be written at all, stays and counts again after a restart.
      this.limiter.takeBack(ipKey, charged);
      throw err;
    }
    if (!turn) {
      await this.passwords.verifyDummy(password);
      return { ok: false, reason: 'invalid' };
    }
    // the stand-in check of a refused request has been made by then
    if ('refused' in turn) return { ok: false, reason: 'locked', user: turn.value };
    const user = turn.value;
    try {
      if (!(await this.passwords.verify(user.passwordHash, password))) {
        const lockedNow = await this.countFailure(user);
        return { ok: false, reason: 'invalid', user, lockedNow };
      }
    } finally {
      turn.done();
    }
    // Disabled accounts get the same answer as a wrong password.
    if (user.disabled) return { ok: false, reason: 'disabled', user };

    const { token, row } = await this.newSession(user.id, ip, userAgent);
    let session: SessionRecord | null;
    try {
      session = await this.users.openSession(row, { passwordHash: user.passwordHash, mark });
    } catch (err) {
      // the password was right: an attempt that fails here (a busy database) is not held against the address
      await this.refund(ipKey);
      throw err;
    }
    if (!session) return { ok: false, reason: 'changed', user };
    await this.refund(ipKey);
    // the right password: the wrong ones counted against this user's own password change are forgotten too
    await this.refund(`own:${user.id}`);
    return { ok: true, token, user, session };
  }

  private async newSession(
    userId: string,
    ip: string | null,
    userAgent: string | null,
  ): Promise<{ token: string; row: NewSession }> {
    const token = randomBytes(32).toString('base64url');
    const life = Math.min(await this.effectiveIdleMs(), this.absoluteMs);
    return {
      token,
      row: {
        tokenHash: hashToken(token),
        userId,
        expiresAt: new Date(Date.now() + life),
        ip,
        userAgent: userAgent?.slice(0, 300) ?? null,
      },
    };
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
    this.firstUse.get(tokenHash)?.();
    return { user, session };
  }

  logout(sessionId: string): Promise<boolean> {
    return this.sessions.delete(sessionId);
  }

  /**
   * Self-service password change: needs the current password. Every session of the user is revoked
   * (including this one) and a fresh session token is issued, so a token that leaked before the
   * change is dead and the caller keeps working with the new one. `audit` is written with the change.
   * `bad_current`: wrong current password or a locked account. `changed`: the account changed meanwhile.
   */
  async changePassword(
    userId: string,
    sessionId: string,
    currentPassword: string,
    newPassword: string,
    ip: string | null,
    userAgent: string | null,
    audit: AuditEvent,
  ): Promise<ChangePasswordResult> {
    // counted for the user, not the address: these must not stop others behind the same address from signing in
    const key = `own:${userId}`;
    if ((await this.charge(key)) === null) return { ok: false, reason: 'throttled' };
    // A stolen session must not be a free oracle for the current password: wrong guesses count
    // against the same lockout as login, and a locked account cannot change its password.
    const turn = await this.turn(userId);
    if (!turn) return { ok: false, reason: 'bad_current' };
    if ('refused' in turn)
      return { ok: false, reason: 'bad_current', user: turn.value, locked: true };
    const user = turn.value;
    try {
      if (!(await this.passwords.verify(user.passwordHash, currentPassword))) {
        const locked = await this.countFailure(user);
        return { ok: false, reason: 'bad_current', user, locked };
      }
    } finally {
      turn.done();
    }
    await this.refund(key);
    // after the current password is proven (no oracle): length, deny list and reuse; throws 400 with the reason
    await this.policy.assertAllowed(newPassword, user);
    const newHash = await this.passwords.hash(newPassword);
    const { token, row } = await this.newSession(userId, ip, userAgent);
    const session = await this.users.changeOwnPassword(
      row,
      { passwordHash: user.passwordHash, sessionId },
      newHash,
      audit,
    );
    if (!session) return { ok: false, reason: 'changed' };
    await this.policy.remember(userId, newHash);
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
