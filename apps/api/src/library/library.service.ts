import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CreateLibraryItemRequestSchema,
  DASHBOARD_SCHEMA_VERSION,
  DashboardDocSchema,
  EnergyUsageReportDocSchema,
  REPORT_SCHEMA_VERSION,
  RenameLibraryItemRequestSchema,
  UpdateLibraryItemRequestSchema,
  hasPermission,
  type AuditAction,
  type LibraryItem,
  type LibraryItemSummary,
  type LibraryKind,
  type LibraryListResponse,
} from '@qtech-ems/contracts';
import {
  DuplicateError,
  LibraryRepository,
  LibraryWriteResult,
  UserRepository,
  type LibraryRecord,
} from '../app-db/app.repositories';
import { AuditService } from '../auth/audit.service';
import type { AuthUser, AuthedRequest } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { SYSTEM_ITEMS, findSystemItem } from './system';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NO_OWNER = '00000000-0000-0000-0000-000000000000';

export const toSummary = (r: LibraryRecord): LibraryItemSummary => ({
  id: r.id,
  kind: r.kind,
  scope: r.scope,
  siteId: r.siteId,
  ownerId: r.ownerId,
  ownerName: r.ownerName,
  name: r.name,
  folder: r.folder,
  schemaVersion: r.schemaVersion,
  revision: r.revision,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const schemaVersionOf = (kind: LibraryKind): number =>
  kind === 'report' ? REPORT_SCHEMA_VERSION : DASHBOARD_SCHEMA_VERSION;

const toItem = (r: LibraryRecord): LibraryItem => ({ ...toSummary(r), doc: r.doc });

const stripDoc = ({ doc: _doc, ...rest }: LibraryItem): LibraryItemSummary => {
  void _doc;
  return rest;
};

/** Library items for dashboards (Phase A). Authorisation, validation and audit live here. */
@Injectable()
export class LibraryService {
  constructor(
    private readonly repo: LibraryRepository,
    private readonly users: UserRepository,
    private readonly hierarchy: HierarchyService,
    private readonly audit: AuditService,
  ) {}

  /**
   * The user row that owns the actor's items. AUTH=off has an identity ("dev") without a user row;
   * for writes a disabled placeholder user is created so the owner foreign key holds.
   */
  private async ownerId(actor: AuthUser, create: boolean): Promise<string> {
    if (UUID_RE.test(actor.id)) return actor.id;
    const found = await this.users.findByUsername(actor.username);
    if (found) return found.id;
    if (!create) return NO_OWNER;
    try {
      const u = await this.users.create({
        username: actor.username,
        displayName: actor.displayName ?? actor.username,
        role: actor.role,
        passwordHash: '!',
      });
      await this.users.setDisabled(u.id, true);
      return u.id;
    } catch (err) {
      if (!(err instanceof DuplicateError)) throw err;
      return (await this.users.findByUsername(actor.username))!.id;
    }
  }

  async list(kind: LibraryKind, siteId: string | undefined, actor: AuthUser) {
    const site = await this.hierarchy.resolveSite(siteId);
    const rows = await this.repo.list(kind, site, await this.ownerId(actor, false));
    const res: LibraryListResponse = {
      system: SYSTEM_ITEMS.filter((i) => i.kind === kind).map(stripDoc),
      shared: rows.filter((r) => r.scope === 'shared').map(toSummary),
      mine: rows.filter((r) => r.scope === 'private').map(toSummary),
    };
    return res;
  }

  async get(id: string, actor: AuthUser): Promise<LibraryItem> {
    const sys = findSystemItem(id);
    if (sys) return sys;
    const r = await this.load(id);
    // Someone else's private item does not exist as far as this user can tell.
    if (r.scope === 'private' && r.ownerId !== (await this.ownerId(actor, false))) {
      throw new NotFoundException(`library item "${id}" not found`);
    }
    return toItem(r);
  }

  async create(body: unknown, actor: AuthUser, req: AuthedRequest): Promise<LibraryItem> {
    const parsed = CreateLibraryItemRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const b = parsed.data;
    this.requireWrite(b.scope, actor);
    const doc = this.validateDoc(b.kind, b.doc);
    const siteId = await this.hierarchy.resolveSite(b.siteId);
    const rec = await this.repo.create({
      kind: b.kind,
      scope: b.scope,
      ownerId: await this.ownerId(actor, true),
      siteId,
      name: b.name,
      folder: b.folder,
      doc,
      schemaVersion: schemaVersionOf(b.kind),
    });
    await this.record(req, 'library_create', rec);
    return toItem(rec);
  }

  async update(
    id: string,
    body: unknown,
    expected: number,
    actor: AuthUser,
    req: AuthedRequest,
  ): Promise<LibraryItem> {
    const parsed = UpdateLibraryItemRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const cur = await this.writable(id, actor);
    const doc = this.validateDoc(cur.kind, parsed.data.doc);
    const res = await this.repo.updateDoc(cur.id, expected, doc, schemaVersionOf(cur.kind));
    const rec = this.settle(res);
    await this.record(req, 'library_update', rec, { revision: rec.revision });
    return toItem(rec);
  }

  async rename(
    id: string,
    body: unknown,
    expected: number,
    actor: AuthUser,
    req: AuthedRequest,
  ): Promise<LibraryItem> {
    const parsed = RenameLibraryItemRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const cur = await this.writable(id, actor);
    const res = await this.repo.rename(cur.id, expected, parsed.data);
    const rec = this.settle(res);
    await this.record(req, 'library_rename', rec, { from: cur.name, to: rec.name });
    return toItem(rec);
  }

  async remove(
    id: string,
    expected: number | null,
    actor: AuthUser,
    req: AuthedRequest,
  ): Promise<void> {
    const cur = await this.writable(id, actor);
    const rec = this.settle(await this.repo.softDelete(cur.id, expected));
    await this.record(req, 'library_delete', rec);
  }

  private async load(id: string): Promise<LibraryRecord> {
    const r = UUID_RE.test(id) ? await this.repo.get(id) : null;
    if (!r) throw new NotFoundException(`library item "${id}" not found`);
    return r;
  }

  /** The item when the actor may change it: shared needs library.write.shared, private needs ownership. */
  private async writable(id: string, actor: AuthUser): Promise<LibraryRecord> {
    if (findSystemItem(id)) throw new ForbiddenException('System library items are read-only');
    const r = await this.load(id);
    if (r.scope === 'private' && r.ownerId !== (await this.ownerId(actor, false))) {
      throw new NotFoundException(`library item "${id}" not found`);
    }
    this.requireWrite(r.scope, actor);
    return r;
  }

  private requireWrite(scope: 'shared' | 'private', actor: AuthUser): void {
    if (scope === 'shared' && !hasPermission(actor.role, 'library.write.shared')) {
      throw new ForbiddenException(
        'Only an engineer or admin can create or change shared library items',
      );
    }
    if (!hasPermission(actor.role, 'library.write.private')) {
      throw new ForbiddenException('Your role cannot save library items');
    }
  }

  /** The document must match its kind: DashboardDoc for dashboards, EnergyUsageReportDoc for report runs. */
  private validateDoc(kind: LibraryKind, doc: unknown): unknown {
    const r =
      kind === 'report'
        ? EnergyUsageReportDocSchema.safeParse(doc)
        : DashboardDocSchema.safeParse(doc);
    if (!r.success) throw new BadRequestException(`doc: ${formatIssues(r.error)}`);
    return r.data;
  }

  private settle(res: LibraryWriteResult): LibraryRecord {
    if (res.kind === 'ok') return res.record;
    if (res.kind === 'not_found') {
      throw new ConflictException({
        message: 'The library item was deleted by someone else',
        details: { currentRevision: null },
      });
    }
    throw new ConflictException({
      message: `The item was changed by someone else (current revision ${res.currentRevision}); reload or overwrite`,
      details: { currentRevision: res.currentRevision },
    });
  }

  private record(
    req: AuthedRequest,
    action: AuditAction,
    r: LibraryRecord,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    return this.audit.record(req, {
      action,
      targetType: 'library_item',
      targetId: r.id,
      detail: { kind: r.kind, scope: r.scope, name: r.name, ...extra },
    });
  }
}
