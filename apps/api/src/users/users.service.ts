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
    const changes: Record<string, unknown> = {};
    const roleChanges = patch.role !== undefined && patch.role !== user.role;
    const disabling = patch.disabled === true && !user.disabled;
    if ((roleChanges || patch.disabled !== undefined) && id === actorId) {
      throw new ConflictException('You cannot change your own role or disabled flag');
    }
    const demotesAdmin = user.role === 'admin' && !user.disabled && (roleChanges || disabling);
    if (demotesAdmin && (await this.users.countActiveAdmins()) <= 1) {
      throw new ConflictException('Cannot remove the last active admin');
    }
    if (patch.displayName !== undefined && patch.displayName !== user.displayName) {
      await this.users.setDisplayName(id, patch.displayName);
      changes.displayName = patch.displayName;
    }
    let revoke = false;
    if (roleChanges) {
      await this.users.setRole(id, patch.role!);
      changes.role = { from: user.role, to: patch.role };
      revoke = true;
    }
    if (patch.disabled !== undefined && patch.disabled !== user.disabled) {
      await this.users.setDisabled(id, patch.disabled);
      changes.disabled = patch.disabled;
      if (patch.disabled) revoke = true;
    }
    if (patch.unlock) {
      await this.users.recordSuccess(id);
      changes.unlock = true;
    }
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
