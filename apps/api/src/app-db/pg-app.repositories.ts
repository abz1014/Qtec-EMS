import { randomUUID } from 'node:crypto';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  AlarmRule,
  HierarchyNode,
  HierarchyIcon,
  SupplyType,
  Winding,
  HierarchyKind,
  LibraryKind,
  LibraryScope,
  SiteSummary,
  layoutHierarchy,
  SETTING_CONTRACT_MDI_KW,
} from '@qtech-ems/contracts';
import { checkBatchSize, PURGE_BATCH_SIZE } from './alarm-purge.repositories';
import { AppDbService, type AppTx } from './app-db.service';
import {
  AlarmAckResult,
  AlarmFilter,
  AlarmRecord,
  AlarmRepository,
  AlarmRulePatch,
  NewAlarm,
  NewAlarmRule,
  AuditEvent,
  AuditFilter,
  AuditRecord,
  AuditRepository,
  DuplicateError,
  HierarchyReplaceResult,
  HierarchyRepository,
  HierarchyRevisionRecord,
  HierarchyState,
  LibraryRecord,
  LibraryRepository,
  LibraryWriteResult,
  NewLibraryItem,
  NewSession,
  NewUser,
  Role,
  SessionRecord,
  SessionRepository,
  SettingRecord,
  SettingsRepository,
  DeviceRetirementResult,
  SiteDevice,
  UserRecord,
  UserChangeResult,
  UserFieldChange,
  changedSince,
  lowersAdmin,
  UserRepository,
  AccountWrite,
  AppliedUserChange,
  NotAllowedError,
  AuditWriteError,
  endsSessions,
} from './app.repositories';
import { onlyConnection, writeContractMdi } from './pg-contract-mdi';
import { isUnanswered } from '../db/pg-client';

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

/** Taken alone by every change of an account, shared by sign-ins, always before any row is touched. */
const ACCOUNT_LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('app_user_change', 0))`;
const ACCOUNT_LOCK_SHARED = `SELECT pg_advisory_xact_lock_shared(hashtextextended('app_user_change', 0))`;

/** The account lock; when it does not come free within the statement limit, `busy` is what the person reads. */
async function lockAccounts(tx: AppTx, lock: string, busy: string): Promise<void> {
  try {
    await tx.query(lock);
  } catch (err) {
    if ((err as { code?: string }).code === '57014') throw new ServiceUnavailableException(busy);
    throw err;
  }
}

const SET_PASSWORD = `UPDATE app_user SET password_hash = $2, password_changed_at = now(),
        failed_count = 0, locked_until = NULL
  WHERE id = $1`;

async function assertStillAdmin(tx: AppTx, actorId: string | null): Promise<void> {
  if (actorId === null) return;
  const rows = await tx.query<UserRow>(`SELECT ${USER_COLS} FROM app_user WHERE id = $1`, [
    actorId,
  ]);
  if (!rows[0] || rows[0].role !== 'admin' || rows[0].disabled) throw new NotAllowedError();
}

/** The audit row of an account change; without it the whole change is rolled back. */
async function auditInChange(tx: AppTx, e: AuditEvent): Promise<void> {
  try {
    await insertAudit(tx, e);
  } catch (err) {
    if (isUnanswered(err)) throw err; // the line, not the audit log; and nothing more can be asked over it
    new Logger('Audit').error(`audit write failed (${e.action}): ${(err as Error).message}`);
    throw new AuditWriteError();
  }
}

const endSessions = (tx: AppTx, userId: string): Promise<number> =>
  tx.execute('DELETE FROM user_session WHERE user_id = $1', [userId]);

export class PgUserRepository implements UserRepository {
  /** Which revocation was the last one of a user; kept in the API process, which is the only one there is. */
  private marks = 0;
  private readonly revoked = new Map<string, number>();

  constructor(private readonly db: AppDbService) {}

  /** One account change: the lock, then the actor's right as it is now, then `fn`. */
  private change<R>(actorId: string | null, fn: (tx: AppTx) => Promise<R>): Promise<R> {
    return this.db.transaction(async (tx) => {
      await lockAccounts(tx, ACCOUNT_LOCK, 'The database is busy, nothing was saved.');
      await assertStillAdmin(tx, actorId);
      return fn(tx);
    });
  }

  async create(user: NewUser, by?: AccountWrite<UserRecord>): Promise<UserRecord> {
    const id = randomUUID();
    try {
      return await this.change(by?.actorId ?? null, async (tx) => {
        const rows = await tx.query<UserRow>(
          `INSERT INTO app_user (id, username, display_name, role, password_hash)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING ${USER_COLS}`,
          [id, user.username, user.displayName, user.role, user.passwordHash],
        );
        const created = toUser(rows[0]!);
        if (by) await auditInChange(tx, by.audit(created));
        return created;
      });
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

  applyChange(
    id: string,
    change: UserFieldChange,
    by?: AccountWrite<AppliedUserChange>,
  ): Promise<UserChangeResult> {
    return this.change(by?.actorId ?? null, async (tx) => {
      const rows = await tx.query<UserRow>(`SELECT ${USER_COLS} FROM app_user WHERE id = $1`, [id]);
      if (!rows[0]) return null;
      const before = toUser(rows[0]);
      if (changedSince(before, change)) return 'stale';
      if (lowersAdmin(before, change)) {
        const others = await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM app_user WHERE role = 'admin' AND disabled = false AND id <> $1`,
          [id],
        );
        if (Number(others[0]!.n) === 0) return 'last-admin';
      }
      await tx.execute(
        `UPDATE app_user SET display_name = COALESCE($2, display_name), role = COALESCE($3, role),
                disabled = COALESCE($4, disabled)
          WHERE id = $1`,
        [id, change.displayName ?? null, change.role?.to ?? null, change.disabled?.to ?? null],
      );
      if (change.unlock) {
        await tx.execute(
          'UPDATE app_user SET failed_count = 0, locked_until = NULL WHERE id = $1',
          [id],
        );
      }
      let sessionsRevoked = 0;
      if (endsSessions(before, change)) {
        if (change.disabled !== undefined) this.mark(id);
        sessionsRevoked = await endSessions(tx, id);
      }
      const after = await tx.query<UserRow>(`SELECT ${USER_COLS} FROM app_user WHERE id = $1`, [
        id,
      ]);
      const applied = { before, user: toUser(after[0]!), sessionsRevoked };
      if (by) await auditInChange(tx, by.audit(applied));
      return applied;
    });
  }

  resetPassword(
    id: string,
    passwordHash: string,
    by: AccountWrite<number>,
  ): Promise<number | null> {
    return this.change(by.actorId, async (tx) => {
      if ((await tx.execute(SET_PASSWORD, [id, passwordHash])) === 0) return null;
      const revoked = await endSessions(tx, id);
      await auditInChange(tx, by.audit(revoked));
      return revoked;
    });
  }

  revokeSessions(id: string, by: AccountWrite<number>): Promise<number> {
    return this.change(by.actorId, async (tx) => {
      this.mark(id);
      const revoked = await endSessions(tx, id);
      await auditInChange(tx, by.audit(revoked));
      return revoked;
    });
  }

  unlock(id: string, by: AccountWrite<void>): Promise<void> {
    return this.change(by.actorId, async (tx) => {
      await tx.execute('UPDATE app_user SET failed_count = 0, locked_until = NULL WHERE id = $1', [
        id,
      ]);
      await auditInChange(tx, by.audit());
    });
  }

  private mark(userId: string): void {
    this.revoked.set(userId, ++this.marks);
  }

  revocationMark(): number {
    return this.marks;
  }

  openSession(
    session: NewSession,
    checked: { passwordHash: string; mark: number },
  ): Promise<SessionRecord | null> {
    return this.db.transaction(async (tx) => {
      await lockAccounts(tx, ACCOUNT_LOCK_SHARED, 'The database is busy. Try to sign in again.');
      if ((this.revoked.get(session.userId) ?? 0) > checked.mark) return null;
      // one statement: the row is only counted as signed in while everything checked still holds
      const good = await tx.execute(
        `UPDATE app_user SET failed_count = 0, locked_until = NULL
          WHERE id = $1 AND password_hash = $2 AND disabled = false
            AND (locked_until IS NULL OR locked_until <= $3)`,
        [session.userId, checked.passwordHash, new Date()],
      );
      return good === 0 ? null : insertSession(tx, session);
    });
  }

  changeOwnPassword(
    session: NewSession,
    checked: { passwordHash: string; sessionId: string },
    newPasswordHash: string,
    audit: AuditEvent,
  ): Promise<SessionRecord | null> {
    return this.change(null, async (tx) => {
      const id = session.userId;
      const asking = await tx.query(`SELECT 1 FROM user_session WHERE id = $1 AND user_id = $2`, [
        checked.sessionId,
        id,
      ]);
      if (asking.length === 0) return null;
      const good = await tx.execute(
        `UPDATE app_user SET password_hash = $3, password_changed_at = now(),
                failed_count = 0, locked_until = NULL
          WHERE id = $1 AND password_hash = $2 AND disabled = false
            AND (locked_until IS NULL OR locked_until <= $4)`,
        [id, checked.passwordHash, newPasswordHash, new Date()],
      );
      if (good === 0) return null;
      await endSessions(tx, id);
      const opened = await insertSession(tx, session);
      await auditInChange(tx, audit);
      return opened;
    });
  }

  async clearExpiredLock(id: string, now: Date): Promise<void> {
    await this.db.execute(
      `UPDATE app_user SET failed_count = 0, locked_until = NULL
        WHERE id = $1 AND locked_until <= $2`,
      [id, now],
    );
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
    return (await this.db.execute(SET_PASSWORD, [id, passwordHash])) > 0;
  }

  async recordFailure(id: string, lockUntil: Date | null, lockAt?: number): Promise<number> {
    const rows = await this.db.query<{ failed_count: number }>(
      `UPDATE app_user SET failed_count = failed_count + 1,
              locked_until = CASE
                WHEN $3::int IS NULL THEN COALESCE($2::timestamptz, locked_until)
                WHEN failed_count + 1 >= $3::int THEN $2::timestamptz
                ELSE locked_until END
        WHERE id = $1
        RETURNING failed_count`,
      [id, lockUntil, lockAt ?? null],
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

async function insertSession(db: AppTx, s: NewSession): Promise<SessionRecord> {
  const rows = await db.query<SessionRow>(
    `INSERT INTO user_session (id, token_hash, user_id, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${SESSION_COLS}`,
    [randomUUID(), s.tokenHash, s.userId, s.expiresAt, s.ip, s.userAgent],
  );
  return toSession(rows[0]!);
}

export class PgSessionRepository implements SessionRepository {
  constructor(private readonly db: AppDbService) {}

  create(s: NewSession): Promise<SessionRecord> {
    return insertSession(this.db, s);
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

/**
 * Stores `value` only while the stored number is still `expected`, in one statement: a second save that waited for
 * the first one's row sees the new number and changes nothing.
 */
async function replaceNumber(
  tx: AppTx,
  siteId: string,
  key: string,
  expected: number | null,
  value: unknown,
): Promise<boolean> {
  const json = JSON.stringify(value);
  const updated = await tx.execute(
    `UPDATE site_setting SET value = $3, updated_at = now()
      WHERE site_id = $1 AND key = $2
        AND (CASE WHEN jsonb_typeof(value -> 'v') = 'number' THEN
               CASE WHEN (value ->> 'v')::numeric > 0 THEN (value ->> 'v')::float8 END
             END) IS NOT DISTINCT FROM $4::float8`,
    [siteId, key, json, expected],
  );
  if (updated > 0) return true;
  if (expected !== null) return false;
  const inserted = await tx.execute(
    'INSERT INTO site_setting (site_id, key, value) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [siteId, key, json],
  );
  return inserted > 0;
}

export class PgSettingsRepository implements SettingsRepository {
  readonly supportsEnergyGuard = true;
  constructor(private readonly db: AppDbService) {}

  async get(siteId: string, key: string): Promise<SettingRecord | null> {
    if (key === SETTING_CONTRACT_MDI_KW) {
      const c = await onlyConnection(this.db, siteId);
      if (c) {
        return c.kw === null ? null : { siteId, key, value: { v: c.kw }, updatedAt: c.updatedAt };
      }
    }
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
  async put(
    siteId: string,
    key: string,
    value: unknown,
    by: string | null = null,
  ): Promise<SettingRecord> {
    if (value === null || typeof value !== 'object') {
      throw new TypeError('setting value must be a JSON object or array, e.g. { v: 1500 }');
    }
    if (key === SETTING_CONTRACT_MDI_KW) {
      await this.db.transaction((tx) => writeContractMdi(tx, siteId, value, by));
      return { siteId, key, value, updatedAt: new Date() };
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

  async save(
    siteId: string,
    values: { key: string; value: { v: unknown } }[],
    by: string | null,
    expect?: { key: string; value: number | null },
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const rest = [...values];
      if (expect) {
        const i = rest.findIndex((w) => w.key === expect.key);
        const [write] = rest.splice(i, 1);
        if (!(await replaceNumber(tx, siteId, expect.key, expect.value, write!.value)))
          return false;
      }
      for (const { key, value } of rest) {
        if (key === SETTING_CONTRACT_MDI_KW) await writeContractMdi(tx, siteId, value, by);
        else
          await tx.execute(
            `INSERT INTO site_setting (site_id, key, value) VALUES ($1, $2, $3)
             ON CONFLICT (site_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
            [siteId, key, JSON.stringify(value)],
          );
      }
      return true;
    });
  }
}

async function insertAudit(db: Pick<AppTx, 'execute'>, e: AuditEvent): Promise<void> {
  await db.execute(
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

export class PgAuditRepository implements AuditRepository {
  constructor(private readonly db: AppDbService) {}

  record(e: AuditEvent): Promise<void> {
    return insertAudit(this.db, e);
  }

  async purge(cutoff: Date, batchSize = PURGE_BATCH_SIZE): Promise<number> {
    const batch = checkBatchSize(batchSize);
    let total = 0;
    for (;;) {
      const n = await this.db.execute(
        `DELETE FROM audit_event WHERE id IN
           (SELECT id FROM audit_event WHERE time < $1 ORDER BY id LIMIT $2)`,
        [cutoff, batch],
      );
      total += n;
      if (n < batch) return total;
    }
  }

  async list(f: AuditFilter): Promise<AuditRecord[]> {
    const rows = await this.db.query<AuditRow>(
      `SELECT id::text AS id, time, actor_id, actor_name, action, target_type, target_id, detail, ip
         FROM audit_event
        WHERE ($2::bigint IS NULL
                OR (time, id) < (SELECT c.time, c.id FROM audit_event c WHERE c.id = $2::bigint))
          AND ($3::timestamptz IS NULL OR time >= $3::timestamptz)
          AND ($4::timestamptz IS NULL OR time < $4::timestamptz)
          AND ($5::jsonb IS NULL OR action IN (SELECT jsonb_array_elements_text($5::jsonb)))
          AND ($6::text IS NULL OR actor_name = $6::text)
          AND ($7::text IS NULL OR target_type = $7::text)
          AND ($8::text IS NULL OR target_id = $8::text)
        ORDER BY time DESC, audit_event.id DESC -- a bare id is the text column above
        LIMIT $1`,
      [
        f.limit,
        f.beforeId ?? null,
        f.from ?? null,
        f.to ?? null,
        f.actions?.length ? JSON.stringify(f.actions) : null,
        f.actor ?? null,
        f.targetType ?? null,
        f.targetId ?? null,
      ],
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

interface NodeRow {
  id: string;
  parent_id: string | null;
  kind: HierarchyKind;
  name: string;
  device_id: string | null;
  is_total: boolean;
  sort_order: number;
  icon: HierarchyIcon | null;
  rating_kv: number | null;
  rating_kva: number | null;
  supply_type: SupplyType | null;
  breaker_name: string | null;
  primary_winding: Winding | null;
  secondary_winding: Winding | null;
  path: string;
  depth: number;
}

interface RevisionRow {
  id: string;
  sha256: string;
  doc: unknown;
  created_by: string;
  created_at: Date;
}

const toRevision = (r: RevisionRow): HierarchyRevisionRecord => ({
  revision: Number(r.id),
  sha256: r.sha256,
  createdBy: r.created_by,
  createdAt: r.created_at,
  doc: r.doc,
});

/**
 * `site` and `device` belong to the collector and live in the history schema; the app pool's
 * search_path is `app`, so they are schema-qualified (T-SQL equivalent: dbo.site, dbo.device).
 */
export class PgHierarchyRepository implements HierarchyRepository {
  constructor(private readonly db: AppDbService) {}

  async siteExists(siteId: string): Promise<boolean> {
    const rows = await this.db.query('SELECT 1 FROM public.site WHERE id = $1', [siteId]);
    return rows.length > 0;
  }

  async listSiteIds(): Promise<string[]> {
    const rows = await this.db.query<{ id: string }>('SELECT id FROM public.site ORDER BY id');
    return rows.map((r) => r.id);
  }

  async listSites(): Promise<SiteSummary[]> {
    return this.db.query<SiteSummary>('SELECT id, name, timezone FROM public.site ORDER BY id');
  }

  async listSiteDevices(siteId: string): Promise<SiteDevice[]> {
    return this.db.query<SiteDevice>(
      `SELECT d.id, d.name, d.enabled, r.retired_at AS "retiredAt"
         FROM public.device d LEFT JOIN app.device_retirement r ON r.device_id = d.id
        WHERE d.site_id = $1 ORDER BY d.id`,
      [siteId],
    );
  }

  async setDeviceRetirement(
    deviceId: string,
    retiredAt: Date | null,
    setBy: string | null,
  ): Promise<DeviceRetirementResult> {
    // One call that locks the device row (FOR UPDATE, inside a SECURITY DEFINER function: the API role may only read
    // `device`), so a meter switched back on at the same moment is never given a date: the write waits for it, reads
    // the row again and answers not_retired.
    const rows = await this.db.query<{ status: string; previous: Date | null }>(
      'SELECT status, previous FROM app.device_retirement_set($1, $2::timestamptz, $3)',
      [deviceId, retiredAt === null ? null : retiredAt.toISOString(), setBy],
    );
    const r = rows[0];
    if (!r || r.status === 'not_found') return { status: 'not_found' };
    if (r.status === 'not_retired') return { status: 'not_retired' };
    return { status: 'ok', previous: r.previous ?? null };
  }

  async lastGoodReading(deviceId: string): Promise<Date | null | 'not_found'> {
    const [dev] = await this.db.query<{ stored: boolean }>(
      `SELECT to_regclass('public.device_last_good') IS NOT NULL AS stored
         FROM public.device WHERE id = $1`,
      [deviceId],
    );
    if (!dev) return 'not_found';
    // Demand and energy are cut at the date, and a kWh counter can be read a minute after the last analog value:
    // the suggestion is the later of the analog minute and the newest good counter minute.
    const analog = await this.lastAnalogReading(deviceId, dev.stored);
    const [counter] = await this.db.query<{ at: Date | null }>(
      `SELECT date_trunc('minute', MAX(f.time)) AS at
         FROM public.tag t
        CROSS JOIN LATERAL (SELECT c.time FROM public.counter_reading c
                             WHERE c.tag_id = t.id AND c.quality = 0 AND c.value IS NOT NULL AND c.time <= now()
                             ORDER BY c.time DESC LIMIT 1) f
        WHERE t.device_id = $1 AND t.is_counter`,
      [deviceId],
    );
    const counted = counter?.at ?? null;
    if (analog === null) return counted;
    return counted !== null && counted > analog ? counted : analog;
  }

  private async lastAnalogReading(deviceId: string, stored: boolean): Promise<Date | null> {
    // the stored value of migration 0026 (F-17), when that table is there and has a row for the meter
    if (stored) {
      const [row] = await this.db.query<{ at: Date }>(
        'SELECT last_good_at AS at FROM public.device_last_good WHERE device_id = $1',
        [deviceId],
      );
      if (row) return row.at;
    }
    // no stored value: the newest minute with a good analog reading, one index probe per tag
    const [found] = await this.db.query<{ at: Date | null }>(
      `SELECT MAX(f.bucket) AS at
         FROM public.tag t
        CROSS JOIN LATERAL (SELECT s.bucket FROM public.sample_1m s
                             WHERE s.tag_id = t.id AND s.n_good > 0 AND s.bucket <= now()
                             ORDER BY s.bucket DESC LIMIT 1) f
        WHERE t.device_id = $1 AND NOT t.is_counter`,
      [deviceId],
    );
    return found?.at ?? null;
  }

  async getCurrent(siteId: string): Promise<HierarchyState> {
    const rev = await this.db.query<{ id: string }>(
      'SELECT id FROM hierarchy_revision WHERE site_id = $1 ORDER BY id DESC LIMIT 1',
      [siteId],
    );
    const rows = await this.db.query<NodeRow>(
      `SELECT id, parent_id, kind, name, device_id, is_total, sort_order, icon, rating_kv, rating_kva, supply_type,
              breaker_name, primary_winding, secondary_winding, path, depth
         FROM hierarchy_node WHERE site_id = $1 ORDER BY depth, sort_order, id`,
      [siteId],
    );
    const nodes = layoutHierarchy(
      rows.map((r) => ({
        id: r.id,
        parentId: r.parent_id,
        kind: r.kind,
        name: r.name,
        deviceId: r.device_id,
        isTotal: r.is_total,
        sortOrder: r.sort_order,
        ...(r.icon !== null ? { icon: r.icon } : {}),
        ...(r.rating_kv !== null ? { ratingKv: Number(r.rating_kv) } : {}),
        ...(r.rating_kva !== null ? { ratingKva: Number(r.rating_kva) } : {}),
        ...(r.supply_type !== null ? { supplyType: r.supply_type } : {}),
        ...(r.breaker_name !== null ? { breakerName: r.breaker_name } : {}),
        ...(r.primary_winding !== null ? { primaryWinding: r.primary_winding } : {}),
        ...(r.secondary_winding !== null ? { secondaryWinding: r.secondary_winding } : {}),
      })),
    );
    return { revision: rev[0] ? Number(rev[0].id) : 0, nodes };
  }

  async replace(
    siteId: string,
    expectedRevision: number,
    nodes: readonly HierarchyNode[],
    doc: unknown,
    sha256: string,
    createdBy: string,
  ): Promise<HierarchyReplaceResult> {
    return this.db.transaction<HierarchyReplaceResult>(async (tx) => {
      // Serialise concurrent saves of the same site (T-SQL: sp_getapplock).
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`hierarchy:${siteId}`]);
      const cur = await tx.query<{ id: string; sha256: string }>(
        'SELECT id, sha256 FROM hierarchy_revision WHERE site_id = $1 ORDER BY id DESC LIMIT 1',
        [siteId],
      );
      const current = cur[0] ? Number(cur[0].id) : 0;
      if (current !== expectedRevision) return { kind: 'conflict', currentRevision: current };
      if (cur[0] && cur[0].sha256 === sha256) {
        return { kind: 'ok', revision: current, changed: false };
      }
      await tx.execute('DELETE FROM hierarchy_node WHERE site_id = $1', [siteId]);
      for (const n of nodes) {
        // `nodes` is parents-first, so the self-FK is satisfied row by row.
        await tx.execute(
          `INSERT INTO hierarchy_node
             (site_id, id, parent_id, kind, name, device_id, is_total, sort_order, icon, rating_kv, rating_kva, supply_type,
              breaker_name, primary_winding, secondary_winding, path, depth)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
          [
            siteId,
            n.id,
            n.parentId,
            n.kind,
            n.name,
            n.deviceId,
            n.isTotal,
            n.sortOrder,
            n.icon ?? null,
            n.ratingKv ?? null,
            n.ratingKva ?? null,
            n.supplyType ?? null,
            n.breakerName ?? null,
            n.primaryWinding ?? null,
            n.secondaryWinding ?? null,
            n.path,
            n.depth,
          ],
        );
      }
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO hierarchy_revision (site_id, sha256, doc, created_by)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [siteId, sha256, JSON.stringify(doc), createdBy],
      );
      return { kind: 'ok', revision: Number(ins[0].id), changed: true };
    });
  }

  async listRevisions(siteId: string, limit: number, before?: number) {
    const rows = await this.db.query<RevisionRow>(
      `SELECT id::text AS id, sha256, created_by, created_at
         FROM hierarchy_revision
        WHERE site_id = $1 AND ($3::bigint IS NULL OR id < $3::bigint)
        ORDER BY hierarchy_revision.id DESC LIMIT $2`, // a bare `id` is the text column above
      [siteId, limit, before ?? null],
    );
    return rows.map((r) => {
      const { doc: _doc, ...rest } = toRevision(r);
      void _doc;
      return rest;
    });
  }

  async getRevision(siteId: string, revision: number): Promise<HierarchyRevisionRecord | null> {
    const rows = await this.db.query<RevisionRow>(
      `SELECT id::text AS id, sha256, doc, created_by, created_at
         FROM hierarchy_revision WHERE site_id = $1 AND id = $2`,
      [siteId, revision],
    );
    return rows[0] ? toRevision(rows[0]) : null;
  }
}

interface LibraryRow {
  id: string;
  kind: LibraryKind;
  scope: LibraryScope;
  owner_id: string;
  owner_name: string;
  site_id: string;
  name: string;
  folder: string;
  doc?: unknown;
  schema_version: number;
  revision: number;
  created_at: Date;
  updated_at: Date;
}

const LIB_COLS = `i.id, i.kind, i.scope, i.owner_id, u.display_name AS owner_name, i.site_id, i.name,
  i.folder, i.schema_version, i.revision, i.created_at, i.updated_at`;
const LIB_FROM = 'library_item i JOIN app_user u ON u.id = i.owner_id';

const toLibrary = (r: LibraryRow): LibraryRecord => ({
  id: r.id,
  kind: r.kind,
  scope: r.scope,
  ownerId: r.owner_id,
  ownerName: r.owner_name,
  siteId: r.site_id,
  name: r.name,
  folder: r.folder,
  ...(r.doc === undefined ? {} : { doc: r.doc }),
  schemaVersion: Number(r.schema_version),
  revision: Number(r.revision),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class PgLibraryRepository implements LibraryRepository {
  constructor(private readonly db: AppDbService) {}

  async list(kind: LibraryKind, siteId: string, ownerId: string): Promise<LibraryRecord[]> {
    const rows = await this.db.query<LibraryRow>(
      `SELECT ${LIB_COLS} FROM ${LIB_FROM}
        WHERE i.deleted_at IS NULL AND i.kind = $1 AND i.site_id = $2
          AND (i.scope = 'shared' OR i.owner_id = $3)
        ORDER BY i.folder, i.name, i.id`,
      [kind, siteId, ownerId],
    );
    return rows.map(toLibrary);
  }

  async get(id: string): Promise<LibraryRecord | null> {
    const rows = await this.db.query<LibraryRow>(
      `SELECT ${LIB_COLS}, i.doc FROM ${LIB_FROM} WHERE i.id = $1 AND i.deleted_at IS NULL`,
      [id],
    );
    return rows[0] ? toLibrary(rows[0]) : null;
  }

  async create(item: NewLibraryItem): Promise<LibraryRecord> {
    const id = randomUUID();
    await this.db.execute(
      `INSERT INTO library_item (id, kind, scope, owner_id, site_id, name, folder, doc, schema_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        item.kind,
        item.scope,
        item.ownerId,
        item.siteId,
        item.name,
        item.folder,
        JSON.stringify(item.doc),
        item.schemaVersion,
      ],
    );
    return (await this.get(id)) as LibraryRecord;
  }

  private async afterWrite(id: string, changed: number): Promise<LibraryWriteResult> {
    const cur = await this.get(id);
    if (!cur) return { kind: 'not_found' };
    if (changed === 0) return { kind: 'conflict', currentRevision: cur.revision };
    return { kind: 'ok', record: cur };
  }

  async updateDoc(
    id: string,
    expectedRevision: number,
    doc: unknown,
    schemaVersion: number,
  ): Promise<LibraryWriteResult> {
    const n = await this.db.execute(
      `UPDATE library_item SET doc = $3, schema_version = $4, revision = revision + 1, updated_at = now()
        WHERE id = $1 AND revision = $2 AND deleted_at IS NULL`,
      [id, expectedRevision, JSON.stringify(doc), schemaVersion],
    );
    return this.afterWrite(id, n);
  }

  async rename(
    id: string,
    expectedRevision: number,
    change: { name?: string; folder?: string },
  ): Promise<LibraryWriteResult> {
    const n = await this.db.execute(
      `UPDATE library_item SET name = COALESCE($3, name), folder = COALESCE($4, folder),
              revision = revision + 1, updated_at = now()
        WHERE id = $1 AND revision = $2 AND deleted_at IS NULL`,
      [id, expectedRevision, change.name ?? null, change.folder ?? null],
    );
    return this.afterWrite(id, n);
  }

  async softDelete(id: string, expectedRevision: number | null): Promise<LibraryWriteResult> {
    const before = await this.get(id);
    if (!before) return { kind: 'not_found' };
    const n = await this.db.execute(
      `UPDATE library_item SET deleted_at = now(), updated_at = now()
        WHERE id = $1 AND ($2::int IS NULL OR revision = $2::int) AND deleted_at IS NULL`,
      [id, expectedRevision],
    );
    if (n === 0) {
      const cur = await this.get(id);
      return cur ? { kind: 'conflict', currentRevision: cur.revision } : { kind: 'not_found' };
    }
    return { kind: 'ok', record: before };
  }
}

interface AlarmRuleRow {
  id: string;
  site_id: string;
  kind: AlarmRule['kind'];
  scope_node_id: string;
  enabled: boolean;
  priority: AlarmRule['priority'];
  params: Record<string, number | null>;
  raise_delay_s: number;
  clear_delay_s: number;
  updated_at: Date;
}

const RULE_COLS =
  'id, site_id, kind, scope_node_id, enabled, priority, params, raise_delay_s, clear_delay_s, updated_at';

const toRule = (r: AlarmRuleRow): AlarmRule => ({
  id: r.id,
  siteId: r.site_id,
  kind: r.kind,
  scopeNodeId: r.scope_node_id === '' ? null : r.scope_node_id,
  enabled: r.enabled,
  priority: r.priority,
  params: r.params,
  raiseDelayS: Number(r.raise_delay_s),
  clearDelayS: Number(r.clear_delay_s),
  updatedAt: r.updated_at.toISOString(),
});

interface AlarmRow {
  id: string;
  site_id: string;
  rule_id: string | null;
  kind: AlarmRecord['kind'];
  device_id: string;
  priority: AlarmRecord['priority'];
  state: AlarmRecord['state'];
  started_at: Date;
  cleared_at: Date | null;
  peak_value: number | null;
  last_value: number | null;
  threshold: number | null;
  unit: string;
  tag_key: string | null;
  direction: AlarmRecord['direction'];
  detail: Record<string, unknown>;
  acknowledged_at: Date | null;
  acknowledged_by: string | null;
  ack_note: string | null;
}

const ALARM_COLS = `id, site_id, rule_id, kind, device_id, priority, state, started_at, cleared_at,
  peak_value, last_value, threshold, unit, tag_key, direction, detail, acknowledged_at,
  acknowledged_by, ack_note`;

const toAlarm = (r: AlarmRow): AlarmRecord => ({
  id: r.id,
  siteId: r.site_id,
  ruleId: r.rule_id,
  kind: r.kind,
  deviceId: r.device_id,
  priority: r.priority,
  state: r.state,
  startedAt: r.started_at,
  clearedAt: r.cleared_at,
  peakValue: r.peak_value,
  lastValue: r.last_value,
  threshold: r.threshold,
  unit: r.unit,
  tagKey: r.tag_key,
  direction: r.direction,
  detail: r.detail,
  acknowledgedAt: r.acknowledged_at,
  acknowledgedBy: r.acknowledged_by,
  ackNote: r.ack_note,
});

export class PgAlarmRepository implements AlarmRepository {
  constructor(private readonly db: AppDbService) {}

  async listRules(siteId: string): Promise<AlarmRule[]> {
    const rows = await this.db.query<AlarmRuleRow>(
      `SELECT ${RULE_COLS} FROM alarm_rule WHERE site_id = $1 ORDER BY kind, scope_node_id`,
      [siteId],
    );
    return rows.map(toRule);
  }

  async getRule(id: string): Promise<AlarmRule | null> {
    const rows = await this.db.query<AlarmRuleRow>(
      `SELECT ${RULE_COLS} FROM alarm_rule WHERE id = $1`,
      [id],
    );
    return rows[0] ? toRule(rows[0]) : null;
  }

  async createRule(rule: NewAlarmRule): Promise<AlarmRule> {
    const id = randomUUID();
    try {
      await this.db.execute(
        `INSERT INTO alarm_rule (id, site_id, kind, scope_node_id, enabled, priority, params, raise_delay_s, clear_delay_s)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          id,
          rule.siteId,
          rule.kind,
          rule.scopeNodeId ?? '',
          rule.enabled,
          rule.priority,
          JSON.stringify(rule.params),
          rule.raiseDelayS,
          rule.clearDelayS,
        ],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw new DuplicateError('alarm rule exists');
      throw err;
    }
    return (await this.getRule(id)) as AlarmRule;
  }

  async updateRule(id: string, patch: AlarmRulePatch): Promise<AlarmRule | null> {
    const n = await this.db.execute(
      `UPDATE alarm_rule SET enabled = COALESCE($2, enabled), priority = COALESCE($3, priority),
              params = COALESCE($4::jsonb, params), raise_delay_s = COALESCE($5, raise_delay_s),
              clear_delay_s = COALESCE($6, clear_delay_s), updated_at = now()
        WHERE id = $1`,
      [
        id,
        patch.enabled ?? null,
        patch.priority ?? null,
        patch.params === undefined ? null : JSON.stringify(patch.params),
        patch.raiseDelayS ?? null,
        patch.clearDelayS ?? null,
      ],
    );
    return n === 0 ? null : this.getRule(id);
  }

  async deleteRule(id: string): Promise<boolean> {
    return (await this.db.execute(`DELETE FROM alarm_rule WHERE id = $1`, [id])) > 0;
  }

  async open(a: NewAlarm): Promise<AlarmRecord> {
    const id = randomUUID();
    try {
      await this.db.execute(
        `INSERT INTO alarm (id, site_id, rule_id, kind, device_id, priority, state, started_at,
                            peak_value, last_value, threshold, unit, tag_key, direction, detail)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          id,
          a.siteId,
          a.ruleId,
          a.kind,
          a.deviceId,
          a.priority,
          a.startedAt,
          a.peakValue,
          a.lastValue,
          a.threshold,
          a.unit,
          a.tagKey,
          a.direction,
          JSON.stringify(a.detail),
        ],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw new DuplicateError('alarm already active');
      throw err;
    }
    return (await this.get(id)) as AlarmRecord;
  }

  async get(id: string): Promise<AlarmRecord | null> {
    const rows = await this.db.query<AlarmRow>(`SELECT ${ALARM_COLS} FROM alarm WHERE id = $1`, [
      id,
    ]);
    return rows[0] ? toAlarm(rows[0]) : null;
  }

  async listActive(siteId: string): Promise<AlarmRecord[]> {
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_COLS} FROM alarm WHERE site_id = $1 AND state = 'active'
        ORDER BY started_at DESC, id DESC`,
      [siteId],
    );
    return rows.map(toAlarm);
  }

  async page(
    f: AlarmFilter,
    limit: number,
    before?: { startedAt: Date; id: string },
  ): Promise<AlarmRecord[]> {
    const where = ['site_id = $1'];
    const params: unknown[] = [f.siteId];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (f.state) add('state = ?', f.state);
    if (f.priority) add('priority = ?', f.priority);
    if (f.kind) add('kind = ?', f.kind);
    if (f.deviceId !== undefined) add('device_id = ?', f.deviceId);
    if (f.from) add('started_at >= ?', f.from);
    if (f.to) add('started_at < ?', f.to);
    if (f.acknowledged === true) where.push('acknowledged_at IS NOT NULL');
    if (f.acknowledged === false) where.push('acknowledged_at IS NULL');
    if (before) {
      params.push(before.startedAt, before.id);
      where.push(
        `(started_at < $${params.length - 1} OR (started_at = $${params.length - 1} AND id < $${params.length}))`,
      );
    }
    params.push(limit);
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_COLS} FROM alarm WHERE ${where.join(' AND ')}
        ORDER BY started_at DESC, id DESC LIMIT $${params.length}`,
      params,
    );
    return rows.map(toAlarm);
  }

  async touch(
    id: string,
    c: { lastValue: number | null; peakValue: number | null; priority?: AlarmRecord['priority'] },
  ): Promise<void> {
    await this.db.execute(
      `UPDATE alarm SET last_value = $2, peak_value = $3, priority = COALESCE($4, priority)
        WHERE id = $1 AND state = 'active'`,
      [id, c.lastValue, c.peakValue, c.priority ?? null],
    );
  }

  async clear(id: string, at: Date, lastValue: number | null): Promise<boolean> {
    const n = await this.db.execute(
      `UPDATE alarm SET state = 'cleared', cleared_at = $2, last_value = COALESCE($3, last_value)
        WHERE id = $1 AND state = 'active'`,
      [id, at, lastValue],
    );
    return n > 0;
  }

  async acknowledge(
    id: string,
    by: string,
    note: string | null,
    at: Date,
  ): Promise<AlarmAckResult> {
    const n = await this.db.execute(
      `UPDATE alarm SET acknowledged_at = $2, acknowledged_by = $3, ack_note = $4
        WHERE id = $1 AND acknowledged_at IS NULL`,
      [id, at, by, note],
    );
    const record = await this.get(id);
    if (!record) return { kind: 'not_found' };
    return { kind: n > 0 ? 'ok' : 'already', record };
  }
}

/** All app-schema repositories on one write pool; the module exposes each under its abstract token. */
@Injectable()
export class PgAppRepositories {
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly settings: SettingsRepository;
  readonly audit: AuditRepository;
  readonly hierarchy: HierarchyRepository;
  readonly library: LibraryRepository;
  readonly alarms: AlarmRepository;

  constructor(db: AppDbService) {
    this.users = new PgUserRepository(db);
    this.sessions = new PgSessionRepository(db);
    this.settings = new PgSettingsRepository(db);
    this.audit = new PgAuditRepository(db);
    this.hierarchy = new PgHierarchyRepository(db);
    this.library = new PgLibraryRepository(db);
    this.alarms = new PgAlarmRepository(db);
  }
}
