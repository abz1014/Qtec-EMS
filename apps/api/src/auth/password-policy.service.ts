import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SecurityRepository } from '../app-db/security.repositories';
import { SystemSettingsService } from '../settings/system-settings.service';
import { PasswordService } from './password.service';

const ERROR_EVERY_MS = 60_000;

let denied: ReadonlySet<string> | undefined;
/** The deny list (auth/common-passwords.txt), lower-case, read once. */
export function commonPasswords(): ReadonlySet<string> {
  denied ??= new Set(
    readFileSync(join(__dirname, 'common-passwords.txt'), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim().toLowerCase())
      .filter((l) => l !== '' && !l.startsWith('#')),
  );
  return denied;
}

/** Why the policy refused a password. Safe to store: it says nothing about the password itself. */
export type PolicyReason = 'too_short' | 'too_common' | 'reused';

/** The 400 the policy throws; `reason` is what the audit trail records (never the password). */
export class PasswordPolicyError extends BadRequestException {
  constructor(
    message: string,
    readonly reason: PolicyReason,
  ) {
    super(message);
  }
}

/** The 503 when the password history cannot be read: the change is refused (fail closed), nothing is saved. */
export const HISTORY_UNAVAILABLE_MESSAGE =
  'Could not check the password history. Try again in a minute; if it keeps happening, contact your administrator.';

export class PasswordHistoryUnavailableError extends ServiceUnavailableException {
  /** What the audit trail records (never the password), like PasswordPolicyError.reason. */
  readonly reason = 'history_unavailable' as const;
  constructor() {
    super(HISTORY_UNAVAILABLE_MESSAGE);
  }
}

export interface PolicySubject {
  id: string;
  /** The current argon2id hash, which counts as the newest history entry. */
  passwordHash: string;
}

/**
 * Password policy (rev3 G7): minimum length (`password_min_length`), the deny list and the reuse of the last N
 * passwords (`password_history`, 0 = off). Settings come through the 60 s cache of SystemSettingsService. The history
 * rule fails closed (D-4): when the history cannot be read the change is refused with a 503 and logged (one error per
 * minute, message only, never a password or hash). A failed history write after a change is only logged.
 */
@Injectable()
export class PasswordPolicyService {
  private readonly log = new Logger('PasswordPolicy');
  private readonly seen = new Map<string, { at: number; suppressed: number }>();

  constructor(
    private readonly settings: SystemSettingsService,
    private readonly repo: SecurityRepository,
    private readonly passwords: PasswordService,
  ) {}

  /** Logs one line per kind+message per minute; repeats are counted and reported on the next line. */
  private fault(what: string, err: unknown): void {
    const key = `${what}: ${(err as Error).message}`;
    const now = Date.now();
    const seen = this.seen.get(key);
    if (seen && now - seen.at < ERROR_EVERY_MS) {
      seen.suppressed++;
      return;
    }
    const extra = seen && seen.suppressed > 0 ? ` (${seen.suppressed} similar suppressed)` : '';
    this.seen.set(key, { at: now, suppressed: 0 });
    if (this.seen.size > 50) {
      for (const [k, v] of this.seen) if (now - v.at >= ERROR_EVERY_MS) this.seen.delete(k);
      // hard cap: Map keeps insertion order, so the first keys are the oldest
      for (const k of this.seen.keys()) {
        if (this.seen.size <= 50) break;
        this.seen.delete(k);
      }
    }
    this.log.error(`password history ${what} failed: ${(err as Error).message}${extra}`);
  }

  /**
   * Throws 400 with a clear message when the password breaks a rule. `subject` is the user whose password changes;
   * without it (a new user) the history rule does not apply.
   */
  async assertAllowed(password: string, subject?: PolicySubject): Promise<void> {
    const min = await this.settings.get('password_min_length');
    if (password.length < min) {
      throw new PasswordPolicyError(`Password must be at least ${min} characters`, 'too_short');
    }
    if (commonPasswords().has(password.toLowerCase())) {
      throw new PasswordPolicyError(
        'That password is too common; choose a different one',
        'too_common',
      );
    }
    const keep = await this.settings.get('password_history');
    if (keep <= 0 || !subject) return;
    let hashes: string[];
    try {
      hashes = await this.repo.recentPasswordHashes(subject.id, keep);
    } catch (err) {
      this.fault('read', err);
      throw new PasswordHistoryUnavailableError();
    }
    // the current hash is the newest entry even when it predates the history table
    for (const h of new Set([subject.passwordHash, ...hashes])) {
      if (await this.passwords.verify(h, password)) {
        throw new PasswordPolicyError(
          `Password was used recently; choose one that is not among your last ${keep} passwords`,
          'reused',
        );
      }
    }
  }

  /** Remembers the hash a user has just got (always, so that turning the history on later has something to compare). */
  async remember(userId: string, passwordHash: string): Promise<void> {
    try {
      await this.repo.addPasswordHash(userId, passwordHash);
    } catch (err) {
      this.fault('write', err);
    }
  }
}
