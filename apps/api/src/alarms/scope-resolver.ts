/**
 * Scope resolution for alarm rules (B1.10, plan rev 3 AD-B2): turns a rule scope into meters through the saved
 * hierarchy. Data rules (wave 2 rule 6): retired (disabled) meters never count; non-metered nodes (site, supply,
 * transformer, areas and feeders without a meter) are looked through; every meter is evaluated on its own, so there
 * is nothing to sum and an ancestor and its descendant cannot double count. The directory per site is cached and
 * invalidated when the hierarchy is saved (`HierarchyService.onSaved`, P1) and after `TTL_MS` as a safety net.
 */
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { isNonMeteredKind, type HierarchyNode } from '@qtech-ems/contracts';
import { HierarchyRepository, type SiteDevice } from '../app-db/app.repositories';
import type { RuleScope } from '@qtech-ems/contracts';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import type { AlarmRuleRecord } from '../app-db/alarm.repositories';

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
  loadedAt: number;
}

/** The hook P1 adds to `HierarchyService`: in-process, called after a successful save or import. */
interface HierarchySavedHook {
  onSaved?: (listener: () => void) => () => void;
}

const isEnabled = (dir: SiteDir, id: string): boolean => dir.devices.get(id)?.enabled === true;

@Injectable()
export class ScopeResolver implements OnModuleInit, OnModuleDestroy {
  private readonly cache = new Map<string, SiteDir>();
  private readonly listeners = new Set<() => void>();
  private unsubscribe: (() => void) | undefined;
  /** Overridable clock for tests. */
  now: () => number = () => Date.now();

  constructor(
    private readonly repo: HierarchyRepository,
    private readonly hierarchy: HierarchyService,
  ) {}

  onModuleInit(): void {
    // TODO(P1): `HierarchyService.onSaved` is added by P1 (W1 polish A). Until it is on main this finds no hook and
    // the cache falls back to SCOPE_CACHE_TTL_MS; the shim below is then the whole integration. Remove the cast once
    // P1 has merged.
    const hook = (this.hierarchy as unknown as HierarchySavedHook).onSaved;
    if (typeof hook === 'function')
      this.unsubscribe = hook.call(this.hierarchy, () => this.invalidate());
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
    this.cache.clear();
    for (const l of [...this.listeners]) l();
  }

  async siteIds(): Promise<string[]> {
    return this.repo.listSiteIds();
  }

  async directory(siteId: string): Promise<SiteDir> {
    const hit = this.cache.get(siteId);
    if (hit && this.now() - hit.loadedAt < SCOPE_CACHE_TTL_MS) return hit;
    const [state, devices] = await Promise.all([
      this.repo.getCurrent(siteId),
      this.repo.listSiteDevices(siteId),
    ]);
    const nodeByDevice = new Map<string, HierarchyNode>();
    for (const n of state.nodes) if (n.deviceId) nodeByDevice.set(n.deviceId, n);
    const dir: SiteDir = {
      siteId,
      nodes: state.nodes,
      nodeById: new Map(state.nodes.map((n) => [n.id, n])),
      nodeByDevice,
      devices: new Map(devices.map((d) => [d.id, d])),
      enabledIds: devices.filter((d) => d.enabled).map((d) => d.id),
      retiredIds: devices.filter((d) => !d.enabled).map((d) => d.id),
      loadedAt: this.now(),
    };
    this.cache.set(siteId, dir);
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

  /**
   * The total meter of a node (or of the site when null): its own meter, else the single `isTotal` meter below it,
   * looking through supply and transformer nodes (site -> supply -> transformer -> incomer). null when there is none
   * or when it is ambiguous (several totals).
   * TODO(P1): replace with the contracts node layout helper (makeNodeLayout, #140) once it is on main.
   */
  totalMeter(dir: SiteDir, nodeId: string | null): string | null {
    const node = nodeId
      ? dir.nodeById.get(nodeId)
      : (dir.nodes.find((n) => n.kind === 'site' && n.parentId === null) ?? dir.nodes[0]);
    if (!node) return null;
    if (node.deviceId) return isEnabled(dir, node.deviceId) ? node.deviceId : null;
    const found = new Set<string>();
    const visit = (parentId: string, depth: number): void => {
      for (const c of dir.nodes) {
        if (c.parentId !== parentId) continue;
        if (c.isTotal && c.deviceId && isEnabled(dir, c.deviceId)) found.add(c.deviceId);
        else if (!c.deviceId && isNonMeteredKind(c.kind) && depth < 8) visit(c.id, depth + 1);
      }
    };
    visit(node.id, 0);
    return found.size === 1 ? [...found][0]! : null;
  }

  /** Meters of a rule document scope. `total` = the rule reads a node total (demand): its total meter. */
  scopeDevices(dir: SiteDir, scope: RuleScope, total = false): string[] {
    switch (scope.kind) {
      case 'all':
        return total ? ((m) => (m ? [m] : []))(this.totalMeter(dir, null)) : [...dir.enabledIds];
      case 'devices':
        return [...new Set(scope.ids)].filter((id) => isEnabled(dir, id));
      case 'node':
        return total
          ? ((m) => (m ? [m] : []))(this.totalMeter(dir, scope.id))
          : this.nodeDevices(dir, scope.id, scope.includeDescendants);
    }
  }

  /**
   * W5 rules (no document, one scope node or the whole site per kind): the most specific rule wins per meter
   * (deepest scope node containing it) and a disabled winner switches the kind off for that meter, exactly like the
   * W5 evaluator. Returns meters per rule id; demand rules get their total meter.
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
          const m = this.totalMeter(dir, r.scopeNodeId);
          if (m) out.get(r.id)!.push(m);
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
