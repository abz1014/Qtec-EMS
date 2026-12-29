import { randomUUID } from 'node:crypto';
import { Logger, NotImplementedException, UnprocessableEntityException } from '@nestjs/common';
import {
  AlarmRule,
  HierarchyIcon,
  HierarchyKind,
  HierarchyNode,
  LibraryKind,
  LibraryScope,
  SiteSummary,
  layoutHierarchy,
} from '@qtech-ems/contracts';
import sql from 'mssql';
import { checkBatchSize, PURGE_BATCH_SIZE } from './alarm-purge.repositories';
import { MssqlAppDb, MssqlParam, TypedParam, big, json, nv } from './mssql-app-db';
import {
  AccountWrite,
  NotAllowedError,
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
  LibraryRecord,
  LibraryRepository,
  LibraryWriteResult,
  NewLibraryItem,
  HierarchyRevisionRecord,
  HierarchyState,
  NewSession,
  NewUser,
  Role,
  SessionRecord,
  SessionRepository,
  SettingRecord,
  SettingsRepository,
  SiteDevice,
  UserRecord,
  UserChangeResult,
  UserRepository,
} from './app.repositories';

/*
 * SQL Server implementations of the app-schema repositories (migration 0008, role ems_app_role).
 * Same contract as pg-app.repositories.ts: API-generated lowercase uuid ids, optimistic revision
 * checks, JSON stored in nvarchar(max) and parsed on read, UTC datetime2(6) read back as Date.
 * Tables are schema-qualified; site/device are read from dbo.
 */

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
  value: string;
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
  detail: string;
  ip: string | null;
}

const USER_COLS =
  'id, username, display_name, role, password_hash, disabled, failed_count, locked_until, password_changed_at';
const SETTING_COLS = 'site_id, [key] AS [key], value, updated_at';
const SESSION_COLS =
  'id, token_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent';

const toUser = (r: UserRow): UserRecord => ({
  id: r.id,
  username: r.username,
  displayName: r.display_name,
  role: r.role,
  passwordHash: r.password_hash,
  disabled: Boolean(r.disabled),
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
  value: JSON.parse(r.value) as unknown,
  updatedAt: r.updated_at,
});

/** 2627 unique constraint, 2601 unique index. */
const isUniqueViolation = (err: unknown): boolean => {
  const n = (err as { number?: number }).number;
  return n === 2627 || n === 2601;
};

export class MssqlUserRepository implements UserRepository {
  private marks = 0;
  private readonly revoked = new Map<string, number>();

  constructor(private readonly db: MssqlAppDb) {}

  // SQL Server is frozen (OD-09): the steps below are what the API did before, one after another, with no lock and no
  // transaction. The app cannot start on SQL Server; only the command line reaches them.
  private async assertStillAdmin(actorId: string | null): Promise<void> {
    if (actorId === null) return;
    const actor = await this.findById(actorId);
    if (!actor || actor.role !== 'admin' || actor.disabled) throw new NotAllowedError();
  }

  /** Best effort, as it was here: the change is already written when the row is. */
  private async audit(e: AuditEvent): Promise<void> {
    try {
      await new MssqlAuditRepository(this.db).record(e);
    } catch (err) {
      new Logger('Audit').warn(`audit write failed (${e.action}): ${(err as Error).message}`);
    }
  }

  async resetPassword(
    id: string,
    passwordHash: string,
    by: AccountWrite<number>,
  ): Promise<number | null> {
    await this.assertStillAdmin(by.actorId);
    if (!(await this.setPassword(id, passwordHash))) return null;
    const revoked = await new MssqlSessionRepository(this.db).deleteForUser(id);
    await this.audit(by.audit(revoked));
    return revoked;
  }

  async revokeSessions(id: string, by: AccountWrite<number>): Promise<number> {
    await this.assertStillAdmin(by.actorId);
    this.revoked.set(id, ++this.marks);
    const revoked = await new MssqlSessionRepository(this.db).deleteForUser(id);
    await this.audit(by.audit(revoked));
    return revoked;
  }

  async unlock(id: string, by: AccountWrite<void>): Promise<void> {
    await this.assertStillAdmin(by.actorId);
    await this.recordSuccess(id);
    await this.audit(by.audit());
  }

  revocationMark(): number {
    return this.marks;
  }

  async openSession(
    session: NewSession,
    checked: { passwordHash: string; mark: number },
  ): Promise<SessionRecord | null> {
    const user = await this.findById(session.userId);
    if (!user || user.disabled || user.passwordHash !== checked.passwordHash) return null;
    if (user.lockedUntil && user.lockedUntil > new Date()) return null;
    if ((this.revoked.get(session.userId) ?? 0) > checked.mark) return null;
    await this.recordSuccess(user.id);
    return new MssqlSessionRepository(this.db).create(session);
  }

  async changeOwnPassword(
    session: NewSession,
    checked: { passwordHash: string; sessionId: string },
    newPasswordHash: string,
    audit: AuditEvent,
  ): Promise<SessionRecord | null> {
    const user = await this.findById(session.userId);
    if (!user || user.disabled || user.passwordHash !== checked.passwordHash) return null;
    if (user.lockedUntil && user.lockedUntil > new Date()) return null;
    const sessions = new MssqlSessionRepository(this.db);
    const mine = await sessions.listForUser(user.id, new Date());
    if (!mine.some((s) => s.id === checked.sessionId)) return null;
    await this.setPassword(user.id, newPasswordHash);
    await sessions.deleteForUser(user.id);
    const opened = await sessions.create(session);
    await this.audit(audit);
    return opened;
  }

  async clearExpiredLock(id: string, now: Date): Promise<void> {
    await this.db.execute(
      `UPDATE app.app_user SET failed_count = 0, locked_until = NULL
        WHERE id = @p1 AND locked_until <= @p2`,
      [id, now],
    );
  }

  async create(user: NewUser, by?: AccountWrite<UserRecord>): Promise<UserRecord> {
    await this.assertStillAdmin(by?.actorId ?? null);
    try {
      const rows = await this.db.query<UserRow>(
        `INSERT INTO app.app_user (id, username, display_name, role, password_hash)
         OUTPUT ${USER_COLS.split(', ')
           .map((c) => `inserted.${c}`)
           .join(', ')}
         VALUES (@p1, @p2, @p3, @p4, @p5)`,
        [randomUUID(), user.username, nv(user.displayName), user.role, user.passwordHash],
      );
      const created = toUser(rows[0]);
      if (by) await this.audit(by.audit(created));
      return created;
    } catch (err) {
      if (isUniqueViolation(err)) throw new DuplicateError(`username "${user.username}" exists`);
      throw err;
    }
  }

  async findById(id: string): Promise<UserRecord | null> {
    const rows = await this.db.query<UserRow>(
      `SELECT ${USER_COLS} FROM app.app_user WHERE id = @p1`,
      [id],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findByUsername(username: string): Promise<UserRecord | null> {
    const rows = await this.db.query<UserRow>(
      `SELECT ${USER_COLS} FROM app.app_user WHERE username = @p1`,
      [username],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async list(): Promise<UserRecord[]> {
    const rows = await this.db.query<UserRow>(
      `SELECT ${USER_COLS} FROM app.app_user ORDER BY username`,
    );
    return rows.map(toUser);
  }

  async count(): Promise<number> {
    const rows = await this.db.query<{ n: number }>('SELECT COUNT(*) AS n FROM app.app_user');
    return Number(rows[0].n);
  }

  async countActiveAdmins(): Promise<number> {
    const rows = await this.db.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM app.app_user WHERE role = 'admin' AND disabled = 0`,
    );
    return Number(rows[0].n);
  }

  // SQL Server is frozen (OD-09): a stub, see app-db.module.ts
  async applyChange(): Promise<UserChangeResult> {
    throw new Error('not available on SQL Server');
  }

  async setDisplayName(id: string, displayName: string): Promise<boolean> {
    return (
      (await this.db.execute('UPDATE app.app_user SET display_name = @p2 WHERE id = @p1', [
        id,
        displayName,
      ])) > 0
    );
  }

  async setRole(id: string, role: Role): Promise<boolean> {
    return (
      (await this.db.execute('UPDATE app.app_user SET role = @p2 WHERE id = @p1', [id, role])) > 0
    );
  }

  async setDisabled(id: string, disabled: boolean): Promise<boolean> {
    return (
      (await this.db.execute('UPDATE app.app_user SET disabled = @p2 WHERE id = @p1', [
        id,
        disabled,
      ])) > 0
    );
  }

  async setPassword(id: string, passwordHash: string): Promise<boolean> {
    return (
      (await this.db.execute(
        `UPDATE app.app_user SET password_hash = @p2, password_changed_at = SYSUTCDATETIME(),
                failed_count = 0, locked_until = NULL
          WHERE id = @p1`,
        [id, passwordHash],
      )) > 0
    );
  }

  async recordFailure(id: string, lockUntil: Date | null, lockAt?: number): Promise<number> {
    const rows = await this.db.query<{ failed_count: number }>(
      `UPDATE app.app_user SET failed_count = failed_count + 1,
              locked_until = CASE
                WHEN CAST(@p3 AS int) IS NULL THEN COALESCE(CAST(@p2 AS datetime2(6)), locked_until)
                WHEN failed_count + 1 >= CAST(@p3 AS int) THEN CAST(@p2 AS datetime2(6))
                ELSE locked_until END
       OUTPUT inserted.failed_count
        WHERE id = @p1`,
      [id, lockUntil, lockAt ?? null],
    );
    return rows[0]?.failed_count ?? 0;
  }

  async recordSuccess(id: string): Promise<void> {
    await this.db.execute(
      'UPDATE app.app_user SET failed_count = 0, locked_until = NULL WHERE id = @p1',
      [id],
    );
  }
}

export class MssqlSessionRepository implements SessionRepository {
  constructor(private readonly db: MssqlAppDb) {}

  async create(s: NewSession): Promise<SessionRecord> {
    const rows = await this.db.query<SessionRow>(
      `INSERT INTO app.user_session (id, token_hash, user_id, expires_at, ip, user_agent)
       OUTPUT inserted.id, inserted.token_hash, inserted.user_id, inserted.created_at,
              inserted.last_seen_at, inserted.expires_at, inserted.ip, inserted.user_agent
       VALUES (@p1, @p2, @p3, @p4, @p5, @p6)`,
      [randomUUID(), s.tokenHash, s.userId, s.expiresAt, s.ip, nv(s.userAgent)],
    );
    return toSession(rows[0]);
  }

  async findByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const rows = await this.db.query<SessionRow>(
      `SELECT ${SESSION_COLS} FROM app.user_session WHERE token_hash = @p1`,
      [tokenHash],
    );
    return rows[0] ? toSession(rows[0]) : null;
  }

  async listForUser(userId: string, now: Date): Promise<SessionRecord[]> {
    const rows = await this.db.query<SessionRow>(
      `SELECT ${SESSION_COLS} FROM app.user_session
        WHERE user_id = @p1 AND expires_at > @p2 ORDER BY created_at DESC, id`,
      [userId, now],
    );
    return rows.map(toSession);
  }

  async touch(id: string, lastSeenAt: Date, expiresAt: Date): Promise<boolean> {
    return (
      (await this.db.execute(
        'UPDATE app.user_session SET last_seen_at = @p2, expires_at = @p3 WHERE id = @p1',
        [id, lastSeenAt, expiresAt],
      )) > 0
    );
  }

  async delete(id: string): Promise<boolean> {
    return (await this.db.execute('DELETE FROM app.user_session WHERE id = @p1', [id])) > 0;
  }

  deleteForUser(userId: string): Promise<number> {
    return this.db.execute('DELETE FROM app.user_session WHERE user_id = @p1', [userId]);
  }

  deleteExpired(now: Date): Promise<number> {
    return this.db.execute('DELETE FROM app.user_session WHERE expires_at < @p1', [now]);
  }
}

export class MssqlSettingsRepository implements SettingsRepository {
  readonly supportsEnergyGuard = false;
  constructor(private readonly db: MssqlAppDb) {}

  async get(siteId: string, key: string): Promise<SettingRecord | null> {
    const rows = await this.db.query<SettingRow>(
      `SELECT ${SETTING_COLS} FROM app.site_setting WHERE site_id = @p1 AND [key] = @p2`,
      [siteId, key],
    );
    return rows[0] ? toSetting(rows[0]) : null;
  }

  async list(siteId: string): Promise<SettingRecord[]> {
    const rows = await this.db.query<SettingRow>(
      `SELECT ${SETTING_COLS} FROM app.site_setting WHERE site_id = @p1 ORDER BY [key]`,
      [siteId],
    );
    return rows.map(toSetting);
  }

  /** UPDATE first, INSERT when absent; a concurrent insert race falls back to UPDATE once. */
  async put(siteId: string, key: string, value: unknown): Promise<SettingRecord> {
    if (value === null || typeof value !== 'object') {
      throw new TypeError('setting value must be a JSON object or array, e.g. { v: 1500 }');
    }
    const text = json(value);
    const update = () =>
      this.db.execute(
        `UPDATE app.site_setting SET value = @p3, updated_at = SYSUTCDATETIME()
          WHERE site_id = @p1 AND [key] = @p2`,
        [siteId, key, text],
      );
    if ((await update()) === 0) {
      try {
        await this.db.execute(
          'INSERT INTO app.site_setting (site_id, [key], value) VALUES (@p1, @p2, @p3)',
          [siteId, key, text],
        );
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        await update();
      }
    }
    return (await this.get(siteId, key)) as SettingRecord;
  }

  /**
   * One value after the other, as before: SQL Server is frozen. `expect` is used only by the energy guard tolerance,
   * which the service refuses here before it gets this far.
   */
  async save(siteId: string, values: { key: string; value: { v: unknown } }[]): Promise<boolean> {
    for (const { key, value } of values) await this.put(siteId, key, value);
    return true;
  }
}

export class MssqlAuditRepository implements AuditRepository {
  constructor(private readonly db: MssqlAppDb) {}

  async record(e: AuditEvent): Promise<void> {
    await this.db.execute(
      `INSERT INTO app.audit_event (actor_id, actor_name, action, target_type, target_id, detail, ip)
       VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7)`,
      [e.actorId, nv(e.actorName), e.action, e.targetType, e.targetId, json(e.detail ?? {}), e.ip],
    );
  }

  async purge(cutoff: Date, batchSize = PURGE_BATCH_SIZE): Promise<number> {
    // `n` is a validated integer (1..5000): TOP needs a constant, so it is part of the text; the cut-off is bound.
    const n = checkBatchSize(batchSize);
    let total = 0;
    for (;;) {
      const done = await this.db.execute(
        `DELETE TOP (${n}) FROM app.audit_event WHERE [time] < @p1`,
        [cutoff],
      );
      total += done;
      if (done < n) return total;
    }
  }

  async list(f: AuditFilter): Promise<AuditRecord[]> {
    const rows = await this.db.query<AuditRow>(
      `SELECT TOP (@p1) CAST(id AS varchar(20)) AS id, [time], actor_id, actor_name, action,
              target_type, target_id, detail, ip
         FROM app.audit_event
        WHERE (@p2 IS NULL OR EXISTS (
                SELECT 1 FROM app.audit_event c
                 WHERE c.id = @p2
                   AND (app.audit_event.[time] < c.[time]
                        OR (app.audit_event.[time] = c.[time] AND app.audit_event.id < c.id))))
          AND (@p3 IS NULL OR [time] >= @p3)
          AND (@p4 IS NULL OR [time] < @p4)
          AND (@p5 IS NULL OR action IN (SELECT a COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p5) WITH (a varchar(64) '$')))
          AND (@p6 IS NULL OR actor_name = @p6)
          AND (@p7 IS NULL OR target_type = @p7)
          AND (@p8 IS NULL OR target_id = @p8)
        ORDER BY [time] DESC, id DESC
        OPTION (RECOMPILE)`,
      [
        f.limit,
        big(f.beforeId ?? null),
        f.from ?? null,
        f.to ?? null,
        f.actions?.length ? json(f.actions) : null,
        nv(f.actor ?? null),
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
      detail: JSON.parse(r.detail) as unknown,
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
  path: string;
  depth: number;
}

interface RevisionRow {
  id: string;
  sha256: string;
  doc?: string;
  created_by: string;
  created_at: Date;
}

export class MssqlHierarchyRepository implements HierarchyRepository {
  constructor(private readonly db: MssqlAppDb) {}

  async siteExists(siteId: string): Promise<boolean> {
    const rows = await this.db.query('SELECT 1 AS x FROM dbo.site WHERE id = @p1', [siteId]);
    return rows.length > 0;
  }

  async listSiteIds(): Promise<string[]> {
    const rows = await this.db.query<{ id: string }>('SELECT id FROM dbo.site ORDER BY id');
    return rows.map((r) => r.id);
  }

  async listSites(): Promise<SiteSummary[]> {
    return this.db.query<SiteSummary>('SELECT id, name, timezone FROM dbo.site ORDER BY id');
  }

  async listSiteDevices(siteId: string): Promise<SiteDevice[]> {
    const rows = await this.db.query<SiteDevice>(
      'SELECT id, name, enabled FROM dbo.device WHERE site_id = @p1 ORDER BY id',
      [siteId],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      enabled: Boolean(r.enabled),
      // retiredAt stays undefined: SQL Server is frozen at 15 (OD-09), it keeps no retirement dates
    }));
  }

  async setDeviceRetirement(): Promise<never> {
    throw new NotImplementedException(
      'retirement dates are not available on SQL Server (frozen at version 15); use PostgreSQL',
    );
  }

  async lastGoodReading(): Promise<never> {
    return this.setDeviceRetirement();
  }

  async getCurrent(siteId: string): Promise<HierarchyState> {
    const rev = await this.db.query<{ id: string }>(
      `SELECT TOP (1) CAST(id AS varchar(20)) AS id FROM app.hierarchy_revision
        WHERE site_id = @p1 ORDER BY id DESC`,
      [siteId],
    );
    const rows = await this.db.query<NodeRow>(
      `SELECT id, parent_id, kind, name, device_id, is_total, sort_order, icon, rating_kv, rating_kva, path, depth
         FROM app.hierarchy_node WHERE site_id = @p1 ORDER BY depth, sort_order, id`,
      [siteId],
    );
    const nodes = layoutHierarchy(
      rows.map((r) => ({
        id: r.id,
        parentId: r.parent_id,
        kind: r.kind,
        name: r.name,
        deviceId: r.device_id,
        isTotal: Boolean(r.is_total),
        sortOrder: r.sort_order,
        ...(r.icon !== null ? { icon: r.icon } : {}),
        ...(r.rating_kv !== null ? { ratingKv: Number(r.rating_kv) } : {}),
        ...(r.rating_kva !== null ? { ratingKva: Number(r.rating_kva) } : {}),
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
    // SQL Server is frozen at version 15 (OD-09) and has no columns for these: refuse, never drop them silently.
    if (
      nodes.some(
        (n) =>
          n.breakerName !== undefined ||
          n.primaryWinding !== undefined ||
          n.secondaryWinding !== undefined,
      )
    ) {
      throw new UnprocessableEntityException(
        'Breaker names and transformer windings cannot be saved on SQL Server; use PostgreSQL.',
      );
    }
    return this.db.transaction<HierarchyReplaceResult>(async (tx) => {
      // Serialise concurrent saves of the same site; released when the transaction ends.
      const lock = await tx.query<{ rc: number }>(
        `DECLARE @rc int;
         EXEC @rc = sp_getapplock @Resource = @p1, @LockMode = 'Exclusive',
              @LockOwner = 'Transaction', @LockTimeout = 10000;
         SELECT @rc AS rc;`,
        [`hierarchy:${siteId}`],
      );
      if (lock[0].rc < 0)
        throw new Error(`hierarchy lock for site "${siteId}" not acquired (${lock[0].rc})`);
      const cur = await tx.query<{ id: string; sha256: string }>(
        `SELECT TOP (1) CAST(id AS varchar(20)) AS id, sha256 FROM app.hierarchy_revision
          WHERE site_id = @p1 ORDER BY id DESC`,
        [siteId],
      );
      const current = cur[0] ? Number(cur[0].id) : 0;
      if (current !== expectedRevision) return { kind: 'conflict', currentRevision: current };
      if (cur[0] && cur[0].sha256 === sha256) {
        return { kind: 'ok', revision: current, changed: false };
      }
      // One statement: the self-FK is checked at statement end, so parents and children go together.
      await tx.execute('DELETE FROM app.hierarchy_node WHERE site_id = @p1', [siteId]);
      for (const n of nodes) {
        // `nodes` is parents-first, so the self-FK is satisfied row by row.
        await tx.execute(
          `INSERT INTO app.hierarchy_node
             (site_id, id, parent_id, kind, name, device_id, is_total, sort_order, icon, rating_kv, rating_kva, path, depth)
           VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9, @p10, @p11, @p12, @p13)`,
          [
            siteId,
            n.id,
            n.parentId,
            n.kind,
            nv(n.name),
            n.deviceId,
            n.isTotal,
            n.sortOrder,
            n.icon ?? null,
            n.ratingKv ?? null,
            n.ratingKva ?? null,
            n.path,
            n.depth,
          ],
        );
      }
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO app.hierarchy_revision (site_id, sha256, doc, created_by)
         OUTPUT CAST(inserted.id AS varchar(20)) AS id
         VALUES (@p1, @p2, @p3, @p4)`,
        [siteId, sha256, json(doc), nv(createdBy)],
      );
      return { kind: 'ok', revision: Number(ins[0].id), changed: true };
    });
  }

  async listRevisions(siteId: string, limit: number, before?: number) {
    const rows = await this.db.query<RevisionRow>(
      `SELECT TOP (@p2) CAST(id AS varchar(20)) AS id, sha256, created_by, created_at
         FROM app.hierarchy_revision
        WHERE site_id = @p1 AND (@p3 IS NULL OR id < @p3)
        ORDER BY id DESC`,
      [siteId, limit, big(before ?? null)],
    );
    return rows.map((r) => ({
      revision: Number(r.id),
      sha256: r.sha256,
      createdBy: r.created_by,
      createdAt: r.created_at,
    }));
  }

  async getRevision(siteId: string, revision: number): Promise<HierarchyRevisionRecord | null> {
    const rows = await this.db.query<RevisionRow>(
      `SELECT CAST(id AS varchar(20)) AS id, sha256, doc, created_by, created_at
         FROM app.hierarchy_revision WHERE site_id = @p1 AND id = @p2`,
      [siteId, big(revision)],
    );
    const r = rows[0];
    return r
      ? {
          revision: Number(r.id),
          sha256: r.sha256,
          createdBy: r.created_by,
          createdAt: r.created_at,
          doc: JSON.parse(r.doc as string) as unknown,
        }
      : null;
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
  doc?: string;
  schema_version: number;
  revision: number;
  created_at: Date;
  updated_at: Date;
}

const LIB_COLS = `i.id, i.kind, i.scope, i.owner_id, u.display_name AS owner_name, i.site_id, i.name,
  i.folder, i.schema_version, i.revision, i.created_at, i.updated_at`;
const LIB_FROM = 'app.library_item i JOIN app.app_user u ON u.id = i.owner_id';

const toLibrary = (r: LibraryRow): LibraryRecord => ({
  id: r.id,
  kind: r.kind,
  scope: r.scope,
  ownerId: r.owner_id,
  ownerName: r.owner_name,
  siteId: r.site_id,
  name: r.name,
  folder: r.folder,
  ...(r.doc === undefined ? {} : { doc: JSON.parse(r.doc) as unknown }),
  schemaVersion: Number(r.schema_version),
  revision: Number(r.revision),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class MssqlLibraryRepository implements LibraryRepository {
  constructor(private readonly db: MssqlAppDb) {}

  async list(kind: LibraryKind, siteId: string, ownerId: string): Promise<LibraryRecord[]> {
    const rows = await this.db.query<LibraryRow>(
      `SELECT ${LIB_COLS} FROM ${LIB_FROM}
        WHERE i.deleted_at IS NULL AND i.kind = @p1 AND i.site_id = @p2
          AND (i.scope = 'shared' OR i.owner_id = @p3)
        ORDER BY i.folder, i.name, i.id`,
      [kind, siteId, ownerId],
    );
    return rows.map(toLibrary);
  }

  async get(id: string): Promise<LibraryRecord | null> {
    const rows = await this.db.query<LibraryRow>(
      `SELECT ${LIB_COLS}, i.doc FROM ${LIB_FROM} WHERE i.id = @p1 AND i.deleted_at IS NULL`,
      [id],
    );
    return rows[0] ? toLibrary(rows[0]) : null;
  }

  async create(item: NewLibraryItem): Promise<LibraryRecord> {
    const id = randomUUID();
    await this.db.execute(
      `INSERT INTO app.library_item (id, kind, scope, owner_id, site_id, name, folder, doc, schema_version)
       VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9)`,
      [
        id,
        item.kind,
        item.scope,
        item.ownerId,
        item.siteId,
        nv(item.name),
        nv(item.folder),
        json(item.doc),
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
      `UPDATE app.library_item SET doc = @p3, schema_version = @p4, revision = revision + 1,
              updated_at = SYSUTCDATETIME()
        WHERE id = @p1 AND revision = @p2 AND deleted_at IS NULL`,
      [id, expectedRevision, json(doc), schemaVersion],
    );
    return this.afterWrite(id, n);
  }

  async rename(
    id: string,
    expectedRevision: number,
    change: { name?: string; folder?: string },
  ): Promise<LibraryWriteResult> {
    const n = await this.db.execute(
      `UPDATE app.library_item SET name = COALESCE(@p3, name), folder = COALESCE(@p4, folder),
              revision = revision + 1, updated_at = SYSUTCDATETIME()
        WHERE id = @p1 AND revision = @p2 AND deleted_at IS NULL`,
      [
        id,
        expectedRevision,
        change.name === undefined ? nv(null) : nv(change.name),
        change.folder === undefined ? nv(null) : nv(change.folder),
      ],
    );
    return this.afterWrite(id, n);
  }

  async softDelete(id: string, expectedRevision: number | null): Promise<LibraryWriteResult> {
    const before = await this.get(id);
    if (!before) return { kind: 'not_found' };
    const n = await this.db.execute(
      `UPDATE app.library_item SET deleted_at = SYSUTCDATETIME(), updated_at = SYSUTCDATETIME()
        WHERE id = @p1 AND deleted_at IS NULL${expectedRevision === null ? '' : ' AND revision = @p2'}`,
      expectedRevision === null ? [id] : [id, expectedRevision],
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
  params: string;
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
  enabled: Boolean(r.enabled),
  priority: r.priority,
  params: JSON.parse(r.params) as Record<string, number | null>,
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
  detail: string;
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
  detail: JSON.parse(r.detail) as Record<string, unknown>,
  acknowledgedAt: r.acknowledged_at,
  acknowledgedBy: r.acknowledged_by,
  ackNote: r.ack_note,
});

/** A float parameter (JS numbers must not be sent as int when they are fractional). */
const flt = (value: number | null): TypedParam => ({ type: () => sql.Float(), value });

export class MssqlAlarmRepository implements AlarmRepository {
  constructor(private readonly db: MssqlAppDb) {}

  async listRules(siteId: string): Promise<AlarmRule[]> {
    const rows = await this.db.query<AlarmRuleRow>(
      `SELECT ${RULE_COLS} FROM app.alarm_rule WHERE site_id = @p1 ORDER BY kind, scope_node_id`,
      [siteId],
    );
    return rows.map(toRule);
  }

  async getRule(id: string): Promise<AlarmRule | null> {
    const rows = await this.db.query<AlarmRuleRow>(
      `SELECT ${RULE_COLS} FROM app.alarm_rule WHERE id = @p1`,
      [id],
    );
    return rows[0] ? toRule(rows[0]) : null;
  }

  async createRule(rule: NewAlarmRule): Promise<AlarmRule> {
    const id = randomUUID();
    try {
      await this.db.execute(
        `INSERT INTO app.alarm_rule (id, site_id, kind, scope_node_id, enabled, priority, params, raise_delay_s, clear_delay_s)
         VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9)`,
        [
          id,
          rule.siteId,
          rule.kind,
          rule.scopeNodeId ?? '',
          rule.enabled,
          rule.priority,
          json(rule.params),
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
      `UPDATE app.alarm_rule SET enabled = COALESCE(@p2, enabled), priority = COALESCE(@p3, priority),
              params = COALESCE(@p4, params), raise_delay_s = COALESCE(@p5, raise_delay_s),
              clear_delay_s = COALESCE(@p6, clear_delay_s), updated_at = SYSUTCDATETIME()
        WHERE id = @p1`,
      [
        id,
        patch.enabled ?? null,
        patch.priority ?? null,
        patch.params === undefined ? nv(null) : json(patch.params),
        patch.raiseDelayS ?? null,
        patch.clearDelayS ?? null,
      ],
    );
    return n === 0 ? null : this.getRule(id);
  }

  async deleteRule(id: string): Promise<boolean> {
    return (await this.db.execute(`DELETE FROM app.alarm_rule WHERE id = @p1`, [id])) > 0;
  }

  async open(a: NewAlarm): Promise<AlarmRecord> {
    const id = randomUUID();
    try {
      await this.db.execute(
        `INSERT INTO app.alarm (id, site_id, rule_id, kind, device_id, priority, state, started_at,
                                peak_value, last_value, threshold, unit, tag_key, direction, detail)
         VALUES (@p1, @p2, @p3, @p4, @p5, @p6, 'active', @p7, @p8, @p9, @p10, @p11, @p12, @p13, @p14)`,
        [
          id,
          a.siteId,
          a.ruleId,
          a.kind,
          a.deviceId,
          a.priority,
          a.startedAt,
          flt(a.peakValue),
          flt(a.lastValue),
          flt(a.threshold),
          a.unit,
          a.tagKey,
          a.direction,
          json(a.detail),
        ],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw new DuplicateError('alarm already active');
      throw err;
    }
    return (await this.get(id)) as AlarmRecord;
  }

  async get(id: string): Promise<AlarmRecord | null> {
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_COLS} FROM app.alarm WHERE id = @p1`,
      [id],
    );
    return rows[0] ? toAlarm(rows[0]) : null;
  }

  async listActive(siteId: string): Promise<AlarmRecord[]> {
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_COLS} FROM app.alarm WHERE site_id = @p1 AND state = 'active'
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
    const where = ['site_id = @p1'];
    const params: MssqlParam[] = [f.siteId];
    const add = (sqlText: string, v: MssqlParam) => {
      params.push(v);
      where.push(sqlText.replace('?', `@p${params.length}`));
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
        `(started_at < @p${params.length - 1} OR (started_at = @p${params.length - 1} AND id < @p${params.length}))`,
      );
    }
    params.push(limit);
    const rows = await this.db.query<AlarmRow>(
      `SELECT TOP (@p${params.length}) ${ALARM_COLS} FROM app.alarm WHERE ${where.join(' AND ')}
        ORDER BY started_at DESC, id DESC`,
      params,
    );
    return rows.map(toAlarm);
  }

  async touch(
    id: string,
    c: { lastValue: number | null; peakValue: number | null; priority?: AlarmRecord['priority'] },
  ): Promise<void> {
    await this.db.execute(
      `UPDATE app.alarm SET last_value = @p2, peak_value = @p3, priority = COALESCE(@p4, priority)
        WHERE id = @p1 AND state = 'active'`,
      [id, flt(c.lastValue), flt(c.peakValue), c.priority ?? null],
    );
  }

  async clear(id: string, at: Date, lastValue: number | null): Promise<boolean> {
    const n = await this.db.execute(
      `UPDATE app.alarm SET state = 'cleared', cleared_at = @p2, last_value = COALESCE(@p3, last_value)
        WHERE id = @p1 AND state = 'active'`,
      [id, at, flt(lastValue)],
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
      `UPDATE app.alarm SET acknowledged_at = @p2, acknowledged_by = @p3, ack_note = @p4
        WHERE id = @p1 AND acknowledged_at IS NULL`,
      [id, at, nv(by), nv(note)],
    );
    const record = await this.get(id);
    if (!record) return { kind: 'not_found' };
    return { kind: n > 0 ? 'ok' : 'already', record };
  }
}

/** All app-schema repositories on one SQL Server pool. */
export class MssqlAppRepositories {
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly settings: SettingsRepository;
  readonly audit: AuditRepository;
  readonly hierarchy: HierarchyRepository;
  readonly library: LibraryRepository;
  readonly alarms: AlarmRepository;

  constructor(db: MssqlAppDb) {
    this.users = new MssqlUserRepository(db);
    this.sessions = new MssqlSessionRepository(db);
    this.settings = new MssqlSettingsRepository(db);
    this.audit = new MssqlAuditRepository(db);
    this.hierarchy = new MssqlHierarchyRepository(db);
    this.library = new MssqlLibraryRepository(db);
    this.alarms = new MssqlAlarmRepository(db);
  }
}
