import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { CreateUserRequest, UpdateUserRequest, UserDto } from '@qtech-ems/contracts';
import {
  AppliedUserChange,
  DuplicateError,
  NotAllowedError,
  UserRecord,
  UserRepository,
} from '../app-db/app.repositories';
import { AuditService } from '../auth/audit.service';
import { DEV_USER, type AuthedRequest } from '../auth/auth.guard';
import { PasswordPolicyService } from '../auth/password-policy.service';
import { PasswordService } from '../auth/password.service';
import { LiveRelayService } from '../live/live-relay.service';

const CHANGED_SINCE =
  'Someone changed this user after you opened this window. Nothing was saved. Close it and look again.';
const NOT_ADMIN = 'Your account no longer has the right to do this. Nothing was saved.';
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

/** Whose right the write checks again. With AUTH=off there is no account behind the request. */
const actorOf = (req: AuthedRequest): string | null =>
  req.user && req.user !== DEV_USER ? req.user.id : null;

const refused = (err: unknown): never => {
  if (err instanceof NotAllowedError) throw new ForbiddenException(NOT_ADMIN);
  throw err;
};

/** Names of the fields that changed, and what they were (never values of secrets). */
function changesOf(patch: UpdateUserRequest, { before, sessionsRevoked }: AppliedUserChange) {
  const changes: Record<string, unknown> = {};
  const previous: Record<string, unknown> = {};
  if (patch.displayName !== undefined && patch.displayName !== before.displayName) {
    changes.displayName = patch.displayName;
    previous.displayName = before.displayName;
  }
  if (patch.role !== undefined && patch.role !== before.role) {
    changes.role = { from: before.role, to: patch.role };
    previous.role = before.role;
  }
  if (patch.disabled !== undefined && patch.disabled !== before.disabled) {
    changes.disabled = patch.disabled;
    previous.disabled = before.disabled;
  }
  if (patch.unlock) changes.unlock = true;
  if (Object.keys(previous).length > 0) changes.previous = previous;
  return { ...changes, sessionsRevoked };
}

@Injectable()
export class UsersService {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordService,
    private readonly policy: PasswordPolicyService,
    private readonly audit: AuditService,
    private readonly live: LiveRelayService,
  ) {}

  async list(): Promise<UserRecord[]> {
    return this.users.list();
  }

  async create(req: AuthedRequest, body: CreateUserRequest): Promise<UserRecord> {
    await this.policy.assertAllowed(body.password);
    try {
      const passwordHash = await this.passwords.hash(body.password);
      const user = await this.users.create(
        {
          username: body.username,
          displayName: body.displayName,
          role: body.role,
          passwordHash,
        },
        {
          actorId: actorOf(req),
          audit: (created) =>
            this.audit.event(req, {
              action: 'user_create',
              targetType: 'user',
              targetId: created.id,
              detail: { username: created.username, role: created.role },
            }),
        },
      );
      await this.policy.remember(user.id, passwordHash);
      return user;
    } catch (err) {
      if (err instanceof DuplicateError) throw new ConflictException('Username already exists');
      return refused(err);
    }
  }

  private async find(id: string): Promise<UserRecord> {
    const u = UUID.test(id) ? await this.users.findById(id) : null;
    if (!u) throw new NotFoundException('User not found');
    return u;
  }

  async update(req: AuthedRequest, id: string, patch: UpdateUserRequest): Promise<UserRecord> {
    await this.find(id);
    // asked of one's own account, a role is only accepted as the one it was changed from
    const newRole = patch.role !== undefined && patch.role !== patch.roleWas;
    if ((newRole || patch.disabled !== undefined) && id === req.user?.id) {
      throw new ConflictException('You cannot change your own role or disabled flag');
    }
    // the checks against what is stored now are part of the write, so two saves cannot both pass them
    const saved = await this.users
      .applyChange(
        id,
        {
          displayName: patch.displayName,
          role: patch.role === undefined ? undefined : { to: patch.role, was: patch.roleWas! },
          disabled:
            patch.disabled === undefined
              ? undefined
              : { to: patch.disabled, was: patch.disabledWas! },
          unlock: patch.unlock,
        },
        {
          actorId: actorOf(req),
          audit: (applied) =>
            this.audit.event(req, {
              action: 'user_update',
              targetType: 'user',
              targetId: id,
              detail: changesOf(patch, applied),
            }),
        },
      )
      .catch(refused);
    if (saved === null) throw new NotFoundException('User not found');
    if (saved === 'stale') throw new ConflictException(CHANGED_SINCE);
    if (saved === 'last-admin') throw new ConflictException('Cannot remove the last active admin');
    if (saved.sessionsRevoked > 0) await this.live.revalidateSessions();
    // not read again: a failure there would call a saved change unavailable
    return saved.user;
  }

  /** Admin password reset: also clears any lockout and revokes every session. */
  async resetPassword(req: AuthedRequest, id: string, password: string): Promise<void> {
    const user = await this.find(id);
    await this.policy.assertAllowed(password, user);
    const passwordHash = await this.passwords.hash(password);
    const revoked = await this.users
      .resetPassword(id, passwordHash, {
        actorId: actorOf(req),
        audit: (sessionsRevoked) =>
          this.audit.event(req, {
            action: 'user_password_reset',
            targetType: 'user',
            targetId: id,
            detail: { sessionsRevoked },
          }),
      })
      .catch(refused);
    if (revoked === null) throw new NotFoundException('User not found');
    await this.policy.remember(id, passwordHash);
    await this.live.revalidateSessions();
  }

  async revokeSessions(req: AuthedRequest, id: string): Promise<number> {
    await this.find(id);
    const revoked = await this.users
      .revokeSessions(id, {
        actorId: actorOf(req),
        audit: (sessionsRevoked) =>
          this.audit.event(req, {
            action: 'user_sessions_revoke',
            targetType: 'user',
            targetId: id,
            detail: { sessionsRevoked },
          }),
      })
      .catch(refused);
    await this.live.revalidateSessions();
    return revoked;
  }
}
