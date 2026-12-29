/**
 * Hierarchy document (AD-A1). The hierarchy is fully user-configured: there are no built-in load
 * categories. Nodes are `site` (the single root), `area`, `feeder` and `meter` (a leaf bound to one
 * device). Any device can be assigned anywhere the nesting rules allow. The same validator runs in
 * the API (authoritative) and in the web editor (instant feedback).
 */
import { z } from "zod";

export const HIERARCHY_KINDS = [
  "site",
  "area",
  "feeder",
  "meter",
  /** Non-metered: the utility supply feeding the site (one-line diagram only). */
  "supply",
  /** Non-metered: a transformer between the supply and the incomer (one-line diagram only). */
  "transformer",
] as const;
export type HierarchyKind = (typeof HIERARCHY_KINDS)[number];

/**
 * Kinds that carry no meter and no energy. They draw on the one-line diagram only and MUST be ignored by
 * every energy, balance and counting computation (they are never a "child" of a balance, never "unmeasured").
 */
export const NON_METERED_KINDS = ["supply", "transformer"] as const;
export const isNonMeteredKind = (kind: HierarchyKind): boolean =>
  (NON_METERED_KINDS as readonly string[]).includes(kind);

/**
 * Where a supply gets its power from (F-2, owner answer A3). Only incomers under a `utility` supply count for
 * billing demand. A supply without a stored type reads as utility.
 */
export const SUPPLY_TYPES = ["utility", "generator", "solar"] as const;
export type SupplyType = (typeof SUPPLY_TYPES)[number];
export const DEFAULT_SUPPLY_TYPE: SupplyType = "utility";

/** Load icon of a node on the one-line diagram. Presentation only; any node kind may carry one. */
export const HIERARCHY_ICONS = [
  "motor",
  "process",
  "fan",
  "pump",
  "lighting",
  "building",
  "generic",
] as const;
export type HierarchyIcon = (typeof HIERARCHY_ICONS)[number];

export const HIERARCHY_RATING_MAX = 10_000_000;

/**
 * Name of a breaker on the one-line diagram (Q1, Q2). It belongs to the node whose drop has the breaker: the
 * incomer breaker to the transformer (for a supply with no transformer, the supply; with no supply, the site root),
 * an area's or feeder's to that node, a meter's to that meter node. A meter marked total has no breaker of its own:
 * its name belongs to its parent, except directly under the site root, where it belongs to the first supply (in
 * sibling order) with no transformer, else to the site root. The validator does not refuse a name on a node that
 * draws no breaker, so that changing the total mark never makes a tree unsaveable or loses text.
 */
export const BREAKER_NAME_MAX = 16;
/** A breaker name may not contain these (Unicode control characters). */
export const BREAKER_NAME_FORBIDDEN_RE = /\p{Cc}/u;

/** Winding connection of a transformer, as on its nameplate. */
export const WINDINGS = ["delta", "star"] as const;
export type Winding = (typeof WINDINGS)[number];

/** Which kinds may be placed directly under a parent of the given kind. */
export const ALLOWED_CHILD_KINDS: Readonly<
  Record<HierarchyKind, readonly HierarchyKind[]>
> = {
  site: ["area", "feeder", "meter", "supply"],
  area: ["area", "feeder", "meter"],
  feeder: ["feeder", "meter"],
  meter: [],
  /** site -> supply -> transformer -> (incomer, areas, feeders) */
  supply: ["transformer"],
  /** Metered nodes hang under the transformer: site -> supply -> transformer -> incomer, areas, feeders. */
  transformer: ["area", "feeder", "meter"],
};

export const HIERARCHY_MAX_NODES = 1000;
/** Matches the app.hierarchy_node.path column (varchar(850) on SQL Server). */
export const HIERARCHY_MAX_PATH_LENGTH = 850;
export const HIERARCHY_NODE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const HierarchyNodeInputSchema = /* @__PURE__ */ z.object({
  id: /* @__PURE__ */ z
    .string()
    .regex(HIERARCHY_NODE_ID_RE, "id must be 1-64 chars of A-Z a-z 0-9 _ -"),
  parentId: /* @__PURE__ */ z.string().min(1).max(64).nullable(),
  kind: /* @__PURE__ */ z.enum(HIERARCHY_KINDS),
  name: /* @__PURE__ */ z.string().trim().min(1).max(200),
  /** Required for `meter`, forbidden otherwise. */
  deviceId: /* @__PURE__ */ z.string().min(1).max(64).nullable().default(null),
  /** This meter measures its parent's total (e.g. the main incomer under the site root). */
  isTotal: /* @__PURE__ */ z.boolean().default(false),
  /** Position among siblings; defaults to the array index. */
  sortOrder: /* @__PURE__ */ z.number().int().min(0).max(1_000_000).optional(),
  /** Load icon for the one-line diagram. */
  icon: /* @__PURE__ */ z.enum(HIERARCHY_ICONS).optional(),
  /** Nominal voltage in kV; only on `supply` and `transformer`. */
  ratingKv: /* @__PURE__ */ z.number().finite().positive().max(HIERARCHY_RATING_MAX).optional(),
  /** Rated power in kVA; only on `transformer`. */
  ratingKva: /* @__PURE__ */ z.number().finite().positive().max(HIERARCHY_RATING_MAX).optional(),
  /** Only on `supply`: utility (default), generator or solar. */
  supplyType: /* @__PURE__ */ z.enum(SUPPLY_TYPES).optional(),
  /** Any kind; absent = not entered. See BREAKER_NAME_MAX for the node a name belongs to. */
  breakerName: /* @__PURE__ */ z
    .string()
    .trim()
    .min(1)
    .max(BREAKER_NAME_MAX)
    .refine((v) => !BREAKER_NAME_FORBIDDEN_RE.test(v), "must not contain control characters")
    .optional(),
  /** Only on `transformer`; absent = not entered. Each may be present without the other. */
  primaryWinding: /* @__PURE__ */ z.enum(WINDINGS).optional(),
  secondaryWinding: /* @__PURE__ */ z.enum(WINDINGS).optional(),
});
export type HierarchyNodeInput = z.input<typeof HierarchyNodeInputSchema>;

/** PUT /hierarchy body. Unknown keys (path, depth from a previous GET) are ignored. */
export const HierarchyDocSchema = /* @__PURE__ */ z.object({
  siteId: /* @__PURE__ */ z.string().min(1).max(64),
  nodes: /* @__PURE__ */ z.array(HierarchyNodeInputSchema).max(HIERARCHY_MAX_NODES),
});
export type HierarchyDoc = z.infer<typeof HierarchyDocSchema>;

/** A node as stored and returned: server-computed `path`, `depth` and `sortOrder`. */
export interface HierarchyNode {
  id: string;
  parentId: string | null;
  kind: HierarchyKind;
  name: string;
  deviceId: string | null;
  isTotal: boolean;
  sortOrder: number;
  icon?: HierarchyIcon;
  ratingKv?: number;
  ratingKva?: number;
  /** Supply nodes only; absent reads as utility. */
  supplyType?: SupplyType;
  /**
   * Name of the breaker in this node's drop (incomer: the transformer, else the supply, else the site root; area,
   * feeder or meter: that node; a total meter's: see BREAKER_NAME_MAX). Absent = not entered.
   */
  breakerName?: string;
  /** Transformer nodes only; absent = not entered. */
  primaryWinding?: Winding;
  /** Transformer nodes only; absent = not entered. */
  secondaryWinding?: Winding;
  /** e.g. `/site1/prod/f3/` */
  path: string;
  depth: number;
}

export interface HierarchyDeviceRef {
  id: string;
  name: string;
  enabled: boolean;
  /** Retirement date (ISO) of a retired meter; null/absent = no known date, so never counted (C-4, OD-05). */
  retiredAt?: string | null;
}

/** A device that still has a meter node but was disabled by collector sync (removed from YAML). */
export interface HierarchyRetiredDevice extends HierarchyDeviceRef {
  nodeId: string;
}

/** GET /hierarchy and PUT /hierarchy response. `revision` 0 means nothing saved yet. */
export interface HierarchyResponse {
  siteId: string;
  revision: number;
  /** Depth-first order, siblings by sortOrder. */
  nodes: HierarchyNode[];
  /** Enabled devices of the site not placed in the tree (the virtual "Unassigned" folder). */
  unassigned: HierarchyDeviceRef[];
  /** Placed devices that are disabled ("Retired" badge); counted only for time before their `retiredAt`, never when it is unknown (OD-05, replacing the 2026-12-04 rule). */
  retired: HierarchyRetiredDevice[];
  /** Disabled devices not placed in the tree: they stay uncounted, and Setup warns (owner answer 88). */
  retiredUnplaced?: (HierarchyDeviceRef & { retiredAt?: string | null })[];
}

/** GET /hierarchy/revisions */
export interface HierarchyRevisionSummary {
  revision: number;
  sha256: string;
  createdBy: string;
  createdAt: string;
}

/** GET /hierarchy/revisions/:revision */
export interface HierarchyRevisionDetail extends HierarchyRevisionSummary {
  doc: HierarchyDoc;
}

export const HIERARCHY_ISSUE_CODES = [
  "duplicate_id",
  "no_root",
  "multiple_roots",
  "root_has_parent",
  "orphan",
  "parent_missing",
  "cycle",
  "bad_nesting",
  "total_not_meter",
  "multiple_totals",
  "meter_needs_device",
  "device_on_non_meter",
  "duplicate_device",
  "unknown_device",
  "device_other_site",
  "path_too_long",
  /** ratingKv/ratingKva on a kind that does not take it. */
  "rating_not_allowed",
  /** supplyType on a node that is not a supply. */
  "supply_type_not_allowed",
  /** primaryWinding or secondaryWinding on a node that is not a transformer. */
  "winding_not_allowed",
] as const;
export type HierarchyIssueCode = (typeof HIERARCHY_ISSUE_CODES)[number];

export interface HierarchyIssue {
  code: HierarchyIssueCode;
  nodeId?: string;
  message: string;
}

export interface ValidateOptions {
  /**
   * Known devices (id -> site). When given, `meter` nodes must reference a device of the document's
   * site. Omit for structure-only validation (the web editor before devices are loaded).
   */
  devices?: ReadonlyMap<string, { siteId: string }>;
}

type NodeIn = z.output<typeof HierarchyNodeInputSchema>;

/** Structural validation. Returns every problem found (empty array when valid). */
export function validateHierarchy(
  doc: { siteId: string; nodes: readonly HierarchyNodeInput[] },
  opts: ValidateOptions = {},
): HierarchyIssue[] {
  const issues: HierarchyIssue[] = [];
  const add = (code: HierarchyIssueCode, message: string, nodeId?: string) =>
    issues.push(
      nodeId === undefined ? { code, message } : { code, nodeId, message },
    );

  const nodes: NodeIn[] = doc.nodes.map((n) => ({
    ...n,
    deviceId: n.deviceId ?? null,
    isTotal: n.isTotal ?? false,
  }));

  const byId = new Map<string, NodeIn>();
  for (const n of nodes) {
    if (byId.has(n.id))
      add("duplicate_id", `Duplicate node id "${n.id}"`, n.id);
    else byId.set(n.id, n);
  }

  const roots = nodes.filter((n) => n.kind === "site");
  if (roots.length === 0)
    add("no_root", "The hierarchy needs exactly one site root");
  if (roots.length > 1)
    add(
      "multiple_roots",
      `Only one site root is allowed, found ${roots.length}`,
      roots[1]?.id,
    );

  for (const n of nodes) {
    if (n.kind === "site") {
      if (n.parentId !== null)
        add("root_has_parent", "The site root cannot have a parent", n.id);
    } else if (n.parentId === null) {
      add(
        "orphan",
        `"${n.name}" has no parent; only the site root has none`,
        n.id,
      );
    } else if (!byId.has(n.parentId)) {
      add(
        "parent_missing",
        `Parent "${n.parentId}" of "${n.id}" does not exist`,
        n.id,
      );
    } else if (n.parentId === n.id) {
      add("cycle", `Node "${n.id}" is its own parent`, n.id);
    } else {
      const parent = byId.get(n.parentId)!;
      if (!ALLOWED_CHILD_KINDS[parent.kind].includes(n.kind)) {
        add(
          "bad_nesting",
          `A ${n.kind} cannot be placed under a ${parent.kind}`,
          n.id,
        );
      }
    }
  }

  // Cycles: follow parent links; a chain that revisits a node never reaches the root.
  const inCycle = new Set<string>();
  for (const n of byId.values()) {
    const seen = new Set<string>();
    let cur: NodeIn | undefined = n;
    while (cur && cur.parentId !== null && cur.parentId !== cur.id) {
      if (seen.has(cur.id)) {
        if (!inCycle.has(cur.id)) {
          add("cycle", `Node "${cur.id}" is part of a cycle`, cur.id);
          let c: NodeIn | undefined = cur;
          do {
            inCycle.add(c!.id);
            c = byId.get(c!.parentId!);
          } while (c && c.id !== cur.id);
        }
        break;
      }
      seen.add(cur.id);
      cur = byId.get(cur.parentId);
    }
  }

  const totals = new Map<string, number>();
  const devicesSeen = new Map<string, string>();
  for (const n of nodes) {
    if (n.isTotal) {
      if (n.kind !== "meter")
        add("total_not_meter", "Only a meter can be marked as total", n.id);
      else if (n.parentId !== null) {
        // At most one total per direct parent. A total under a transformer measures that transformer, so a
        // supply with two transformers may have one incomer each (their measures add up); the parent's own
        // total, when it has one, wins over them.
        const owner: string = n.parentId;
        const count = (totals.get(owner) ?? 0) + 1;
        totals.set(owner, count);
        if (count === 2)
          add(
            "multiple_totals",
            `Parent "${owner}" has more than one total meter`,
            n.id,
          );
      }
    }
    if (n.kind === "meter") {
      if (n.deviceId === null) {
        add("meter_needs_device", `Meter "${n.name}" needs a device`, n.id);
      } else {
        const first = devicesSeen.get(n.deviceId);
        if (first !== undefined)
          add(
            "duplicate_device",
            `Device "${n.deviceId}" is already used by "${first}"`,
            n.id,
          );
        else devicesSeen.set(n.deviceId, n.id);
        if (opts.devices) {
          const d = opts.devices.get(n.deviceId);
          if (!d)
            add(
              "unknown_device",
              `Device "${n.deviceId}" does not exist on this site`,
              n.id,
            );
          else if (d.siteId !== doc.siteId)
            add(
              "device_other_site",
              `Device "${n.deviceId}" belongs to another site`,
              n.id,
            );
        }
      }
    } else if (n.deviceId !== null) {
      add(
        "device_on_non_meter",
        `Only a meter can have a device (${n.kind} "${n.id}")`,
        n.id,
      );
    }
  }

  for (const n of nodes) {
    const kind: HierarchyKind = n.kind;
    const kvBad = n.ratingKv !== undefined && kind !== "supply" && kind !== "transformer";
    const kvaBad = n.ratingKva !== undefined && kind !== "transformer";
    if (kvBad || kvaBad)
      add(
        "rating_not_allowed",
        `${kvBad ? "ratingKv" : "ratingKva"} is not allowed on a ${kind}`,
        n.id,
      );
  }

  for (const n of nodes) {
    if (n.supplyType !== undefined && n.kind !== "supply")
      add(
        "supply_type_not_allowed",
        `supplyType is not allowed on a ${n.kind}`,
        n.id,
      );
  }

  for (const n of nodes) {
    if (n.kind === "transformer") continue;
    const field =
      n.primaryWinding !== undefined
        ? "primaryWinding"
        : n.secondaryWinding !== undefined
          ? "secondaryWinding"
          : null;
    if (field)
      add("winding_not_allowed", `${field} is not allowed on a ${n.kind}`, n.id);
  }

  // Path length, only when the structure is sound enough to walk.
  if (issues.every((i) => i.code !== "cycle" && i.code !== "parent_missing")) {
    for (const n of nodes) {
      let len = 1;
      let cur: NodeIn | undefined = n;
      while (cur) {
        len += cur.id.length + 1;
        cur = cur.parentId === null ? undefined : byId.get(cur.parentId);
      }
      if (len > HIERARCHY_MAX_PATH_LENGTH)
        add(
          "path_too_long",
          `Path of "${n.id}" exceeds ${HIERARCHY_MAX_PATH_LENGTH} characters`,
          n.id,
        );
    }
  }
  return issues;
}

/**
 * Computes path, depth and sibling order for a VALID document (run validateHierarchy first).
 * Output is depth-first: parents before children, siblings by sortOrder (ties: array index).
 * `sortOrder` is normalised to the dense 0..n-1 position among siblings.
 */
export function layoutHierarchy(
  nodes: readonly HierarchyNodeInput[],
): HierarchyNode[] {
  const children = new Map<
    string | null,
    { n: HierarchyNodeInput; idx: number }[]
  >();
  nodes.forEach((n, idx) => {
    const key = n.parentId ?? null;
    const list = children.get(key) ?? [];
    list.push({ n, idx });
    children.set(key, list);
  });
  const out: HierarchyNode[] = [];
  const walk = (parentId: string | null, parentPath: string, depth: number) => {
    const list = (children.get(parentId) ?? []).sort(
      (a, b) =>
        (a.n.sortOrder ?? a.idx) - (b.n.sortOrder ?? b.idx) || a.idx - b.idx,
    );
    list.forEach(({ n }, position) => {
      const path = `${parentPath}${n.id}/`;
      out.push({
        id: n.id,
        parentId: n.parentId ?? null,
        kind: n.kind,
        name: n.name.trim(),
        deviceId: n.deviceId ?? null,
        isTotal: n.isTotal ?? false,
        sortOrder: position,
        ...(n.icon !== undefined ? { icon: n.icon } : {}),
        ...(n.ratingKv !== undefined ? { ratingKv: n.ratingKv } : {}),
        ...(n.ratingKva !== undefined ? { ratingKva: n.ratingKva } : {}),
        ...(n.supplyType !== undefined ? { supplyType: n.supplyType } : {}),
        ...(n.breakerName !== undefined ? { breakerName: n.breakerName.trim() } : {}),
        ...(n.primaryWinding !== undefined ? { primaryWinding: n.primaryWinding } : {}),
        ...(n.secondaryWinding !== undefined ? { secondaryWinding: n.secondaryWinding } : {}),
        path,
        depth,
      });
      walk(n.id, path, depth + 1);
    });
  };
  walk(null, "/", 0);
  return out;
}
