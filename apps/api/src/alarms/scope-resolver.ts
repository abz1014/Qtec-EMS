/**
 * Scope resolution for alarm rules (B1.10, plan rev 3 AD-B2): turns a rule scope into meters through the saved
 * hierarchy. Data rules (wave 2 rule 6): retired (disabled) meters never count; non-metered nodes (site, supply,
 * transformer, areas and feeders without a meter) are looked through; every meter is evaluated on its own and an
 * ancestor and its descendant cannot double count; a demand rule is the one exception, it sums the incomers that
 * cover its node (`coveringTotals`) or reads one pinned meter. The directory per site is cached and
 * invalidated when the hierarchy is saved (`HierarchyService.onSaved`, P1) and after `TTL_MS` as a safety net.
 */
import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import {
  incomerDeviceIds,
  missingIncomer,
  successorsAsTotals,
  type DemandSource,
  type HierarchyNode,
} from '@qtech-ems/contracts';
import { HierarchyRepository, type SiteDevice } from '../app-db/app.repositories';
import type { RuleScope } from '@qtech-ems/contracts';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import type { AlarmRuleRecord } from '../app-db/alarm.repositories';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';

export const SCOPE_CACHE_TTL_MS = 60_000;

export interface SiteDir {
  siteId: string;
  nodes: readonly HierarchyNode[];
  nodeById: ReadonlyMap<string, HierarchyNode>;
  /** device id -> the node it is placed on. */
  nodeByDevice: ReadonlyMap<string, HierarchyNode>;
  devices: ReadonlyMap<string, SiteDevice>;
  /** Enabled devices of the site (placed or not), sorted. */
  enabledIds: readonly string[];
  /** Devices disabled by collector sync (retired), placed or not. */
  retiredIds: readonly string[];
  /** F-11: the old meter of every replacement that is not undone (a chain has several); it may be in use again. */
  replacedIds: readonly string[];
  loadedAt: number;
}

const isEnabled = (dir: SiteDir, id: string): boolean => dir.devices.get(id)?.enabled === true;

@Injectable()
export class ScopeResolver implements OnModuleInit, OnModuleDestroy {
  private readonly cache = new Map<string, SiteDir>();
  /** Bumped by every invalidate(); a load that started before it must not fill the cache with what it read. */
  private generation = 0;
  private readonly listeners = new Set<() => void>();
  private unsubscribe: (() => void) | undefined;
  /** Overridable clock for tests. */
  now: () => number = () => Date.now();

  constructor(
    private readonly repo: HierarchyRepository,
    private readonly hierarchy: HierarchyService,
    @Optional() private readonly replacements?: MeterReplacementRepository,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.hierarchy.onSaved(() => this.invalidate());
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    this.listeners.clear();
  }

  /** The cache was dropped (hierarchy saved): the host rebuilds its rules. Returns the unsubscribe function. */
  onInvalidated(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  invalidate(): void {
    this.generation += 1;
    this.cache.clear();
    for (const l of [...this.listeners]) l();
  }

  async siteIds(): Promise<string[]> {
    return this.repo.listSiteIds();
  }

  async directory(siteId: string): Promise<SiteDir> {
    const hit = this.cache.get(siteId);
    if (hit && this.now() - hit.loadedAt < SCOPE_CACHE_TTL_MS) return hit;
    const generation = this.generation;
    const [state, devices, links] = await Promise.all([
      this.repo.getCurrent(siteId),
      this.repo.listSiteDevices(siteId),
      this.replacements?.list(siteId),
    ]);
    // SQL Server keeps no links (`not_available`)
    const saved = Array.isArray(links) ? links.filter((l) => !l.undoneAt) : [];
    // F-11: a successor beside the old meter's node holds its Total, so the incomer is not missing
    const nodes = successorsAsTotals(
      state.nodes,
      saved,
      new Set(devices.filter((d) => !d.enabled).map((d) => d.id)),
    );
    const nodeByDevice = new Map<string, HierarchyNode>();
    for (const n of nodes) if (n.deviceId) nodeByDevice.set(n.deviceId, n);
    const dir: SiteDir = {
      siteId,
      nodes,
      nodeById: new Map(nodes.map((n) => [n.id, n])),
      nodeByDevice,
      devices: new Map(devices.map((d) => [d.id, d])),
      enabledIds: devices.filter((d) => d.enabled).map((d) => d.id),
      retiredIds: devices.filter((d) => !d.enabled).map((d) => d.id),
      replacedIds: saved.map((l) => l.oldDeviceId),
      loadedAt: this.now(),
    };
    // A save landed while this load was reading: the result may predate it, so hand it out once but do not cache it.
    if (generation === this.generation) this.cache.set(siteId, dir);
    return dir;
  }

  // ------------------------------------------------------------------------------------------ resolution

  /** Meters of a node: its whole subtree, or (without descendants) the meters reached through non-metered nodes. */
  nodeDevices(dir: SiteDir, nodeId: string, includeDescendants: boolean): string[] {
    const node = dir.nodeById.get(nodeId);
    if (!node) return [];
    let ids: string[];
    if (includeDescendants) {
      ids = dir.nodes
        .filter((n) => n.deviceId && n.path.startsWith(node.path))
        .map((n) => n.deviceId as string);
    } else {
      ids = [];
      const children = new Map<string, HierarchyNode[]>();
      for (const n of dir.nodes) {
        if (n.parentId) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n]);
      }
      const visit = (n: HierarchyNode): void => {
        if (n.deviceId) {
          ids.push(n.deviceId);
          return;
        }
        for (const c of children.get(n.id) ?? []) visit(c);
      };
      visit(node);
    }
    return [...new Set(ids)].filter((id) => isEnabled(dir, id));
  }

  /** The incomer missing below a node (or the site when null): disabled or retired, with no other Total in its place. */
  private lostIncomer(dir: SiteDir, nodeId: string | null): HierarchyNode | null {
    return missingIncomer(dir.nodes, nodeId, new Set(dir.retiredIds));
  }

  /**
   * The incomers that measure a node (or the site when null) for demand: see `incomerDeviceIds`. Every one of them is
   * summed by the rule (supply with two transformers, several incomers on the site), an ancestor and its descendants
   * count once, retired meters are left out. Empty when nothing measures the node, and when an incomer is missing: what is left
   * would be a partial sum, or feeders that never equal the bill.
   */
  coveringTotals(dir: SiteDir, nodeId: string | null): string[] {
    const node = nodeId
      ? dir.nodeById.get(nodeId)
      : (dir.nodes.find((n) => n.kind === 'site' && n.parentId === null) ?? dir.nodes[0]);
    if (!node || this.lostIncomer(dir, nodeId)) return [];
    return incomerDeviceIds(dir.nodes, node.id, new Set(dir.retiredIds)).filter((id) =>
      isEnabled(dir, id),
    );
  }

  /**
   * The meters a demand rule reads. Sum mode (default): every covering incomer. Meter mode: the pinned meter only,
   * valid while it exists, is not retired and sits under the rule's node; otherwise `unresolved` says why (never a
   * silent fall back to the sum).
   */
  demandSources(
    dir: SiteDir,
    nodeId: string | null,
    source: DemandSource | undefined,
  ): { ids: string[]; mode: 'sum' | 'meter'; unresolved?: string } {
    if (source?.mode === 'meter') {
      const why = this.pinProblem(dir, nodeId, source.deviceId);
      return why
        ? { ids: [], mode: 'meter', unresolved: why }
        : { ids: [source.deviceId], mode: 'meter' };
    }
    const lost = this.lostIncomer(dir, nodeId);
    if (lost) {
      return { ids: [], mode: 'sum', unresolved: `incomer "${lost.name}" is disabled or retired` };
    }
    const ids = this.coveringTotals(dir, nodeId);
    return ids.length > 0
      ? { ids, mode: 'sum' }
      : { ids, mode: 'sum', unresolved: 'no incomer (Total meter) measures the rule node' };
  }

  /** Why a pinned meter cannot serve a demand rule on this node, or null when it can. */
  pinProblem(dir: SiteDir, nodeId: string | null, deviceId: string): string | null {
    if (!dir.devices.has(deviceId)) return `pinned meter "${deviceId}" does not exist in the site`;
    if (!isEnabled(dir, deviceId)) return `pinned meter "${deviceId}" is retired`;
    if (nodeId !== null && !this.nodeDevices(dir, nodeId, true).includes(deviceId)) {
      return `pinned meter "${deviceId}" is not under the rule node`;
    }
    return null;
  }

  /** Meters of a rule document scope. `total` = the rule reads a node total (demand): its covering incomers. */
  scopeDevices(dir: SiteDir, scope: RuleScope, total = false): string[] {
    switch (scope.kind) {
      case 'all':
        return total ? this.coveringTotals(dir, null) : [...dir.enabledIds];
      case 'devices':
        return [...new Set(scope.ids)].filter((id) => isEnabled(dir, id));
      case 'node':
        return total
          ? this.coveringTotals(dir, scope.id)
          : this.nodeDevices(dir, scope.id, scope.includeDescendants);
    }
  }

  /**
   * W5 rules (no document, one scope node or the whole site per kind): the most specific rule wins per meter
   * (deepest scope node containing it) and a disabled winner switches the kind off for that meter, exactly like the
   * W5 evaluator. Returns meters per rule id; demand rules get every covering incomer (summed by the engine).
   */
  resolveLegacy(dir: SiteDir, rules: readonly AlarmRuleRecord[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const byKind = new Map<string, AlarmRuleRecord[]>();
    for (const r of rules) {
      out.set(r.id, []);
      byKind.set(r.kind, [...(byKind.get(r.kind) ?? []), r]);
    }
    for (const [kind, list] of byKind) {
      if (kind === 'demand_mdi') {
        for (const r of list) {
          out.get(r.id)!.push(...this.coveringTotals(dir, r.scopeNodeId));
        }
        continue;
      }
      for (const id of dir.enabledIds) {
        const path = dir.nodeByDevice.get(id)?.path;
        let best: AlarmRuleRecord | null = null;
        let bestLen = -1;
        for (const r of list) {
          if (r.scopeNodeId === null) {
            if (bestLen < 0) best = r;
            continue;
          }
          const node = dir.nodeById.get(r.scopeNodeId);
          if (node && path && path.startsWith(node.path) && node.path.length > bestLen) {
            best = r;
            bestLen = node.path.length;
          }
        }
        if (best) out.get(best.id)!.push(id);
      }
    }
    return out;
  }

  /** "Site / Area / Feeder" of a meter (names), or null when it is not placed. */
  nodePath(dir: SiteDir, deviceId: string): string | null {
    let n = dir.nodeByDevice.get(deviceId);
    if (!n) return null;
    const names: string[] = [];
    for (let guard = 0; n && guard < 32; guard++) {
      names.unshift(n.name);
      n = n.parentId ? dir.nodeById.get(n.parentId) : undefined;
    }
    return names.join(' / ');
  }
}
