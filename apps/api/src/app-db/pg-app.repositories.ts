import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppDbService } from './app-db.service';
import {
  AuditEvent,
  AuditRecord,
  AuditRepository,
  DuplicateError,
  NewSession,
  NewUser,
  Role,
  SessionRecord,
  SessionRepository,
  SettingRecord,
  SettingsRepository,
  UserRecord,
  UserRepository,
} from './app.repositories';

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  password_hash: string;
  disabled: boolean;
  failed_count: number;
  locked_until: Date | null;
  password_changed_at: Date;
}

interface SessionRow {
  id: string;
  token_hash: string;
  user_id: string;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  ip: string | null;
  user_agent: string | null;
}

interface SettingRow {
  site_id: string;
  key: string;
  value: unknown;
  updated_at: Date;
}

interface AuditRow {
  id: string;
  time: Date;
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  detail: unknown;
  ip: string | null;
}

const USER_COLS =
  'id, username, display_name, role, password_hash, disabled, failed_count, locked_until, password_changed_at';
const SETTING_COLS = 'site_id, key, value, updated_at';
const SESSION_COLS =
  'id, token_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent';

const toUser = (r: UserRow): UserRecord => ({
  id: r.id,
  username: r.username,
  displayName: r.display_name,
  role: r.role,
  passwordHash: r.password_hash,
  disabled: r.disabled,
  failedCount: r.failed_count,
  lockedUntil: r.locked_until,
  passwordChangedAt: r.password_changed_at,
});

const toSession = (r: SessionRow): SessionRecord => ({
  id: r.id,
  tokenHash: r.token_hash,
  userId: r.user_id,
  createdAt: r.created_at,
  lastSeenAt: r.last_seen_at,
  expiresAt: r.expires_at,
  ip: r.ip,
  userAgent: r.user_agent,
});

const toSetting = (r: SettingRow): SettingRecord => ({
  siteId: r.site_id,
  key: r.key,
  value: r.value,
  updatedAt: r.updated_at,
});

const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === '23505';

/*
 * PostgreSQL implementations of the app-schema repositories. SQL stays within what T-SQL can
 * mirror: no ON CONFLICT, no arrays, API-generated ids, optimistic revision checks, positional
 * parameters only.
 */

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: AppDbService) {}

  async create(user: NewUser): Promise<UserRecord> {
    const id = randomUUID();
    try {
      const rows = await this.db.query<UserRow>(
        `INSERT INTO app_user (id, username, display_name, role, password_hash)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${USER_COLS}`,
        [id, user.username, user.displayName, user.role, user.passwordHash],
      );
      return toUser(rows[0]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new DuplicateError(`username "${user.username}" exists`);
      throw err;
    }
  }

  async findById(id: string): Promise<UserRecord | null> {
    const rows = await this.db.query<UserRow>(`SELECT ${USER_COLS} FROM app_user WHERE id = $1`, [
      id,
    ]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findByUsername(username: string): Promise<UserRecord | null> {
    const rows = await this.db.query<UserRow>(
      `SELECT ${USER_COLS} FROM app_user WHERE username = $1`,
      [username],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async list(): Promise<UserRecord[]> {
    const rows = await this.db.query<UserRow>(
      `SELECT ${USER_COLS} FROM app_user ORDER BY username`,
    );
    return rows.map(toUser);
  }

  async count(): Promise<number> {
    const rows = await this.db.query<{ n: string }>('SELECT count(*) AS n FROM app_user');
    return Number(rows[0].n);
  }

  async countActiveAdmins(): Promise<number> {
    const rows = await this.db.query<{ n: string }>(
      `SELECT count(*) AS n FROM app_user WHERE role = 'admin' AND disabled = false`,
    );
    return Number(rows[0].n);
  }

  async setDisplayName(id: string, displayName: string): Promise<boolean> {
    return (
      (await this.db.execute('UPDATE app_user SET display_name = $2 WHERE id = $1', [
        id,
        displayName,
      ])) > 0
    );
  }

  async setRole(id: string, role: Role): Promise<boolean> {
    return (await this.db.execute('UPDATE app_user SET role = $2 WHERE id = $1', [id, role])) > 0;
  }

  async setDisabled(id: string, disabled: boolean): Promise<boolean> {
    return (
      (await this.db.execute('UPDATE app_user SET disabled = $2 WHERE id = $1', [id, disabled])) > 0
    );
  }

  async setPassword(id: string, passwordHash: string): Promise<boolean> {
    return (
      (await this.db.execute(
        `UPDATE app_user SET password_hash = $2, password_changed_at = now(),
                failed_count = 0, locked_until = NULL
          WHERE id = $1`,
        [id, passwordHash],
      )) > 0
    );
  }

  async recordFailure(id: string, lockUntil: Date | null): Promise<number> {
    const rows = await this.db.query<{ failed_count: number }>(
      `UPDATE app_user SET failed_count = failed_count + 1, locked_until = COALESCE($2, locked_until)
        WHERE id = $1
        RETURNING failed_count`,
      [id, lockUntil],
    );
    return rows[0]?.failed_count ?? 0;
  }

  async recordSuccess(id: string): Promise<void> {
    await this.db.execute(
      'UPDATE app_user SET failed_count = 0, locked_until = NULL WHERE id = $1',
      [id],
    );
  }
}

export class PgSessionRepository implements SessionRepository {
  constructor(private readonly db: AppDbService) {}

  async create(s: NewSession): Promise<SessionRecord> {
    const rows = await this.db.query<SessionRow>(
      `INSERT INTO user_session (id, token_hash, user_id, expires_at, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${SESSION_COLS}`,
      [randomUUID(), s.tokenHash, s.userId, s.expiresAt, s.ip, s.userAgent],
    );
    return toSession(rows[0]);
  }

  async findByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const rows = await this.db.query<SessionRow>(
      `SELECT ${SESSION_COLS} FROM user_session WHERE token_hash = $1`,
      [tokenHash],
    );
    return rows[0] ? toSession(rows[0]) : null;
  }

  async listForUser(userId: string, now: Date): Promise<SessionRecord[]> {
    const rows = await this.db.query<SessionRow>(
      `SELECT ${SESSION_COLS} FROM user_session
        WHERE user_id = $1 AND expires_at > $2 ORDER BY created_at DESC, id`,
      [userId, now],
    );
    return rows.map(toSession);
  }

  async touch(id: string, lastSeenAt: Date, expiresAt: Date): Promise<boolean> {
    return (
      (await this.db.execute(
        'UPDATE user_session SET last_seen_at = $2, expires_at = $3 WHERE id = $1',
        [id, lastSeenAt, expiresAt],
      )) > 0
    );
  }

  async delete(id: string): Promise<boolean> {
    return (await this.db.execute('DELETE FROM user_session WHERE id = $1', [id])) > 0;
  }

  deleteForUser(userId: string): Promise<number> {
    return this.db.execute('DELETE FROM user_session WHERE user_id = $1', [userId]);
  }

  deleteExpired(now: Date): Promise<number> {
    return this.db.execute('DELETE FROM user_session WHERE expires_at < $1', [now]);
  }
}

export class PgSettingsRepository implements SettingsRepository {
  constructor(private readonly db: AppDbService) {}

  async get(siteId: string, key: string): Promise<SettingRecord | null> {
    const rows = await this.db.query<SettingRow>(
      `SELECT ${SETTING_COLS} FROM site_setting WHERE site_id = $1 AND key = $2`,
      [siteId, key],
    );
    return rows[0] ? toSetting(rows[0]) : null;
  }

  async list(siteId: string): Promise<SettingRecord[]> {
    const rows = await this.db.query<SettingRow>(
      `SELECT ${SETTING_COLS} FROM site_setting WHERE site_id = $1 ORDER BY key`,
      [siteId],
    );
    return rows.map(toSetting);
  }

  /** UPDATE first, INSERT when absent; a concurrent insert race falls back to UPDATE once. */
  async put(siteId: string, key: string, value: unknown): Promise<SettingRecord> {
    if (value === null || typeof value !== 'object') {
      throw new TypeError('setting value must be a JSON object or array, e.g. { v: 1500 }');
    }
    const json = JSON.stringify(value);
    const update = () =>
      this.db.execute(
        'UPDATE site_setting SET value = $3, updated_at = now() WHERE site_id = $1 AND key = $2',
        [siteId, key, json],
      );
    if ((await update()) === 0) {
      try {
        await this.db.execute(
          'INSERT INTO site_setting (site_id, key, value) VALUES ($1, $2, $3)',
          [siteId, key, json],
        );
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        await update();
      }
    }
    return (await this.get(siteId, key)) as SettingRecord;
  }
}

export class PgAuditRepository implements AuditRepository {
  constructor(private readonly db: AppDbService) {}

  async record(e: AuditEvent): Promise<void> {
    await this.db.execute(
      `INSERT INTO audit_event (actor_id, actor_name, action, target_type, target_id, detail, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        e.actorId,
        e.actorName,
        e.action,
        e.targetType,
        e.targetId,
        JSON.stringify(e.detail ?? {}),
        e.ip,
      ],
    );
  }

  async list(limit: number, beforeId?: string): Promise<AuditRecord[]> {
    const rows = await this.db.query<AuditRow>(
      `SELECT id::text AS id, time, actor_id, actor_name, action, target_type, target_id, detail, ip
         FROM audit_event
        WHERE ($2::bigint IS NULL OR id < $2::bigint)
        ORDER BY id DESC
        LIMIT $1`,
      [limit, beforeId ?? null],
    );
    return rows.map((r) => ({
      id: r.id,
      time: r.time,
      actorId: r.actor_id,
      actorName: r.actor_name,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      detail: r.detail,
      ip: r.ip,
    }));
  }
}

/** All app-schema repositories on one write pool; the module exposes each under its abstract token. */
@Injectable()
export class PgAppRepositories {
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly settings: SettingsRepository;
  readonly audit: AuditRepository;

  constructor(db: AppDbService) {
    this.users = new PgUserRepository(db);
    this.sessions = new PgSessionRepository(db);
    this.settings = new PgSettingsRepository(db);
    this.audit = new PgAuditRepository(db);
  }
}
