import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  HIERARCHY_NODE_ID_RE,
  HierarchyDocSchema,
  HierarchyNode,
  HierarchyResponse,
  HierarchyRevisionDetail,
  HierarchyRevisionSummary,
  layoutHierarchy,
  SiteSummary,
  validateHierarchy,
} from '@qtech-ems/contracts';
import { AuditRepository, HierarchyRepository } from '../app-db/app.repositories';
import { QueryReader } from '../common/query-reader';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface Actor {
  id: string;
  username: string;
}

/** The document form stored in hierarchy_revision (no derived path/depth), so it can be PUT back. */
function toDoc(siteId: string, nodes: readonly HierarchyNode[]) {
  return {
    siteId,
    nodes: [...nodes]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((n) => ({
        id: n.id,
        parentId: n.parentId,
        kind: n.kind,
        name: n.name,
        deviceId: n.deviceId,
        isTotal: n.isTotal,
        sortOrder: n.sortOrder,
        ...(n.icon !== undefined ? { icon: n.icon } : {}),
        ...(n.ratingKv !== undefined ? { ratingKv: n.ratingKv } : {}),
        ...(n.ratingKva !== undefined ? { ratingKva: n.ratingKva } : {}),
        ...(n.supplyType !== undefined ? { supplyType: n.supplyType } : {}),
        ...(n.breakerName !== undefined ? { breakerName: n.breakerName } : {}),
        ...(n.primaryWinding !== undefined ? { primaryWinding: n.primaryWinding } : {}),
        ...(n.secondaryWinding !== undefined ? { secondaryWinding: n.secondaryWinding } : {}),
      })),
  };
}

/** What an `onSaved` listener is told after a save that changed the hierarchy. */
export interface HierarchySavedEvent {
  siteId: string;
  revision: number;
}

@Injectable()
export class HierarchyService {
  private readonly savedListeners = new Set<(e: HierarchySavedEvent) => void>();

  constructor(
    private readonly repo: HierarchyRepository,
    private readonly audit: AuditRepository,
  ) {}

  /**
   * In-process hook for services that cache hierarchy-derived data (the alarm scope resolver): called after
   * every save (the PUT, an import and a restore all end here) that created a new revision. A listener that
   * throws never fails the save. Returns the unsubscribe function.
   */
  onSaved(listener: (e: HierarchySavedEvent) => void): () => void {
    this.savedListeners.add(listener);
    return () => {
      this.savedListeners.delete(listener);
    };
  }

  /** The given site, or the only site when none is given. */
  async resolveSite(siteId: string | undefined): Promise<string> {
    if (siteId !== undefined) {
      if (!(await this.repo.siteExists(siteId))) {
        throw new NotFoundException(`site "${siteId}" not found`);
      }
      return siteId;
    }
    const ids = await this.repo.listSiteIds();
    if (ids.length === 1) return ids[0];
    throw new BadRequestException(
      ids.length === 0 ? 'no site exists yet' : 'siteId is required (more than one site exists)',
    );
  }

  async listSites(): Promise<SiteSummary[]> {
    return this.repo.listSites();
  }

  /**
   * Device ids placed at or below a node (a meter node yields its own device). Throws 404 for
   * an unknown node. `siteId` is the node's site.
   */
  async subtreeDevices(
    nodeId: string,
    siteId: string | undefined,
  ): Promise<{ siteId: string; deviceIds: string[] }> {
    if (!HIERARCHY_NODE_ID_RE.test(nodeId)) throw new BadRequestException('invalid node id');
    const sites =
      siteId !== undefined ? [await this.resolveSite(siteId)] : await this.repo.listSiteIds();
    for (const s of sites) {
      const { nodes } = await this.repo.getCurrent(s);
      const node = nodes.find((n) => n.id === nodeId);
      if (!node) continue;
      const deviceIds = nodes
        .filter((n) => n.deviceId && n.path.startsWith(node.path))
        .map((n) => n.deviceId as string);
      return { siteId: s, deviceIds: [...new Set(deviceIds)] };
    }
    throw new NotFoundException(`node "${nodeId}" not found`);
  }

  async get(siteId: string): Promise<HierarchyResponse> {
    const [state, devices] = await Promise.all([
      this.repo.getCurrent(siteId),
      this.repo.listSiteDevices(siteId),
    ]);
    const placed = new Map<string, string>();
    for (const n of state.nodes) if (n.deviceId) placed.set(n.deviceId, n.id);
    // OD-05: the date a retired meter stops counting; null = no known date (never counted)
    // absent (undefined) when the database engine keeps no dates (SQL Server): the web hides the date form
    const isoOrNull = (at: string | Date | null | undefined) =>
      at === undefined ? undefined : at ? new Date(at).toISOString() : null;
    return {
      siteId,
      revision: state.revision,
      nodes: state.nodes,
      unassigned: devices
        .filter((d) => d.enabled && !placed.has(d.id))
        .map((d) => ({ id: d.id, name: d.name, enabled: d.enabled })),
      retired: devices
        .filter((d) => !d.enabled && placed.has(d.id))
        .map(({ retiredAt, ...d }) => ({
          ...d,
          retiredAt: isoOrNull(retiredAt),
          nodeId: placed.get(d.id)!,
        })),
      retiredUnplaced: devices
        .filter((d) => !d.enabled && !placed.has(d.id))
        .map((d) => ({
          id: d.id,
          name: d.name,
          enabled: d.enabled,
          retiredAt: isoOrNull(d.retiredAt),
        })),
    };
  }

  async save(
    body: unknown,
    expectedRevision: number,
    actor: Actor,
    ip: string | null = null,
  ): Promise<HierarchyResponse> {
    const parsed = HierarchyDocSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      );
    }
    const doc = parsed.data;
    if (!(await this.repo.siteExists(doc.siteId))) {
      throw new NotFoundException(`site "${doc.siteId}" not found`);
    }
    const devices = new Map(
      (await this.repo.listSiteDevices(doc.siteId)).map((d) => [d.id, { siteId: doc.siteId }]),
    );
    // Only this site's devices are known, so another site's device reads as unknown_device.
    const issues = validateHierarchy(doc, { devices });
    if (issues.length > 0) {
      throw new UnprocessableEntityException({
        message: `hierarchy is invalid: ${issues.length} problem(s), first: ${issues[0].message}`,
        details: { issues },
      });
    }
    const nodes = layoutHierarchy(doc.nodes);
    const stored = toDoc(doc.siteId, nodes);
    const sha256 = createHash('sha256').update(JSON.stringify(stored)).digest('hex');
    const result = await this.repo.replace(
      doc.siteId,
      expectedRevision,
      nodes,
      stored,
      sha256,
      actor.username,
    );
    if (result.kind === 'conflict') {
      throw new ConflictException({
        message: `hierarchy was changed by someone else (current revision ${result.currentRevision}, your If-Match ${expectedRevision}); reload and retry`,
        details: { currentRevision: result.currentRevision },
      });
    }
    if (result.changed) {
      await this.audit.record({
        action: 'hierarchy.save',
        actorId: UUID_RE.test(actor.id) ? actor.id : null,
        actorName: actor.username,
        targetType: 'site',
        targetId: doc.siteId,
        detail: { revision: result.revision, nodes: nodes.length, sha256 },
        ip,
      });
      for (const l of [...this.savedListeners]) {
        try {
          l({ siteId: doc.siteId, revision: result.revision });
        } catch {
          // a broken subscriber must not turn a stored revision into a failed request
        }
      }
    }
    return this.get(doc.siteId);
  }

  async revisions(siteId: string, q: { limit: number; before?: number }) {
    const rows = await this.repo.listRevisions(siteId, q.limit, q.before);
    return rows.map((r): HierarchyRevisionSummary => ({
      revision: r.revision,
      sha256: r.sha256,
      createdBy: r.createdBy,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async revision(siteId: string, revision: number): Promise<HierarchyRevisionDetail> {
    const r = await this.repo.getRevision(siteId, revision);
    if (!r) throw new NotFoundException(`revision ${revision} not found`);
    return {
      revision: r.revision,
      sha256: r.sha256,
      createdBy: r.createdBy,
      createdAt: r.createdAt.toISOString(),
      doc: r.doc as HierarchyRevisionDetail['doc'],
    };
  }
}

export function parseRevisionsQuery(q: Record<string, unknown>) {
  const r = new QueryReader(q);
  const siteId = r.id('siteId', false);
  const limit = r.int('limit', { min: 1, max: 200, default: 50 });
  const before = r.int('before', { min: 1, max: 2_000_000_000 });
  r.done();
  return { siteId, limit: limit!, before };
}

/** Parses an If-Match value: `3`, `"3"` or `W/"3"`. Returns null when malformed. */
export function parseIfMatch(header: string | undefined): number | null {
  if (header === undefined) return null;
  const m = /^\s*(?:W\/)?"?(\d{1,9})"?\s*$/.exec(header);
  return m ? Number(m[1]) : null;
}
