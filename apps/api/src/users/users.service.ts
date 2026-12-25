import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { CreateUserRequest, UpdateUserRequest, UserDto } from '@qtech-ems/contracts';
import {
  DuplicateError,
  SessionRepository,
  UserRecord,
  UserRepository,
} from '../app-db/app.repositories';
import { PasswordPolicyService } from '../auth/password-policy.service';
import { PasswordService } from '../auth/password.service';

const CHANGED_SINCE =
  'Someone changed this user after you opened this window. Nothing was saved. Close it and look again.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function toUserDto(u: UserRecord): UserDto {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    disabled: u.disabled,
    failedCount: u.failedCount,
    lockedUntil: u.lockedUntil && u.lockedUntil > new Date() ? u.lockedUntil.toISOString() : null,
    passwordChangedAt: u.passwordChangedAt.toISOString(),
  };
}

export interface UserChange {
  user: UserRecord;
  /** Names of the fields that changed (for the audit trail; never values of secrets). */
  changes: Record<string, unknown>;
  sessionsRevoked: number;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly passwords: PasswordService,
    private readonly policy: PasswordPolicyService,
  ) {}

  async list(): Promise<UserRecord[]> {
    return this.users.list();
  }

  async create(req: CreateUserRequest): Promise<UserRecord> {
    await this.policy.assertAllowed(req.password);
    try {
      const passwordHash = await this.passwords.hash(req.password);
      const user = await this.users.create({
        username: req.username,
        displayName: req.displayName,
        role: req.role,
        passwordHash,
      });
      await this.policy.remember(user.id, passwordHash);
      return user;
    } catch (err) {
      if (err instanceof DuplicateError) throw new ConflictException('Username already exists');
      throw err;
    }
  }

  private async find(id: string): Promise<UserRecord> {
    const u = UUID.test(id) ? await this.users.findById(id) : null;
    if (!u) throw new NotFoundException('User not found');
    return u;
  }

  async update(actorId: string, id: string, patch: UpdateUserRequest): Promise<UserChange> {
    const user = await this.find(id);
    // `roleWas` too: a role that differs from the one read here would let a request put back a role being taken away
    const newRole =
      patch.role !== undefined && (patch.role !== user.role || patch.roleWas !== user.role);
    if ((newRole || patch.disabled !== undefined) && id === actorId) {
      throw new ConflictException('You cannot change your own role or disabled flag');
    }
    // the checks against what is stored now are part of the write, so two saves cannot both pass them
    const saved = await this.users.applyChange(id, {
      displayName: patch.displayName,
      role: patch.role === undefined ? undefined : { to: patch.role, was: patch.roleWas! },
      disabled:
        patch.disabled === undefined ? undefined : { to: patch.disabled, was: patch.disabledWas! },
    });
    if (saved === null) throw new NotFoundException('User not found');
    if (saved === 'stale') throw new ConflictException(CHANGED_SINCE);
    if (saved === 'last-admin') throw new ConflictException('Cannot remove the last active admin');
    const { before } = saved;
    const changes: Record<string, unknown> = {};
    const previous: Record<string, unknown> = {};
    let revoke = false;
    if (patch.displayName !== undefined && patch.displayName !== before.displayName) {
      changes.displayName = patch.displayName;
      previous.displayName = before.displayName;
    }
    if (patch.role !== undefined && patch.role !== before.role) {
      changes.role = { from: before.role, to: patch.role };
      previous.role = before.role;
      revoke = true;
    }
    if (patch.disabled !== undefined && patch.disabled !== before.disabled) {
      changes.disabled = patch.disabled;
      previous.disabled = before.disabled;
      if (patch.disabled) revoke = true;
    }
    if (patch.unlock) {
      await this.users.recordSuccess(id);
      changes.unlock = true;
    }
    if (Object.keys(previous).length > 0) changes.previous = previous;
    const sessionsRevoked = revoke ? await this.sessions.deleteForUser(id) : 0;
    return { user: await this.find(id), changes, sessionsRevoked };
  }

  /** Admin password reset: also clears any lockout and revokes every session. */
  async resetPassword(id: string, password: string): Promise<number> {
    const user = await this.find(id);
    await this.policy.assertAllowed(password, user);
    const passwordHash = await this.passwords.hash(password);
    await this.users.setPassword(id, passwordHash);
    await this.policy.remember(id, passwordHash);
    return this.sessions.deleteForUser(id);
  }

  async revokeSessions(id: string): Promise<number> {
    await this.find(id);
    return this.sessions.deleteForUser(id);
  }
}
