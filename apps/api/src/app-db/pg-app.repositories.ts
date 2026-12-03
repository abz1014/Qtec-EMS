import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  HierarchyNode,
  HierarchyKind,
  LibraryKind,
  LibraryScope,
  SiteSummary,
  layoutHierarchy,
} from '@qtech-ems/contracts';
import { AppDbService } from './app-db.service';
import {
  AuditEvent,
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
  SiteDevice,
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

interface NodeRow {
  id: string;
  parent_id: string | null;
  kind: HierarchyKind;
  name: string;
  device_id: string | null;
  is_total: boolean;
  sort_order: number;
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
      'SELECT id, name, enabled FROM public.device WHERE site_id = $1 ORDER BY id',
      [siteId],
    );
  }

  async getCurrent(siteId: string): Promise<HierarchyState> {
    const rev = await this.db.query<{ id: string }>(
      'SELECT id FROM hierarchy_revision WHERE site_id = $1 ORDER BY id DESC LIMIT 1',
      [siteId],
    );
    const rows = await this.db.query<NodeRow>(
      `SELECT id, parent_id, kind, name, device_id, is_total, sort_order, path, depth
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
             (site_id, id, parent_id, kind, name, device_id, is_total, sort_order, path, depth)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            siteId,
            n.id,
            n.parentId,
            n.kind,
            n.name,
            n.deviceId,
            n.isTotal,
            n.sortOrder,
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
        ORDER BY id DESC LIMIT $2`,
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

/** All app-schema repositories on one write pool; the module exposes each under its abstract token. */
@Injectable()
export class PgAppRepositories {
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly settings: SettingsRepository;
  readonly audit: AuditRepository;
  readonly hierarchy: HierarchyRepository;
  readonly library: LibraryRepository;

  constructor(db: AppDbService) {
    this.users = new PgUserRepository(db);
    this.sessions = new PgSessionRepository(db);
    this.settings = new PgSettingsRepository(db);
    this.audit = new PgAuditRepository(db);
    this.hierarchy = new PgHierarchyRepository(db);
    this.library = new PgLibraryRepository(db);
  }
}
