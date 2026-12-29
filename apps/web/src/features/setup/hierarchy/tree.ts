import {
  ALLOWED_CHILD_KINDS,
  BREAKER_NAME_FORBIDDEN_RE,
  BREAKER_NAME_MAX,
  HIERARCHY_NODE_ID_RE,
  HIERARCHY_RATING_MAX,
  type HierarchyIcon,
  type HierarchyKind,
  type HierarchyNode,
  type HierarchyNodeInput,
  type SupplyType,
  type Winding,
} from '@qtech-ems/contracts';

/** Editing model: the same shape PUT /hierarchy takes. Sibling order is `sortOrder` (dense, per parent). */
export interface EditNode {
  id: string;
  parentId: string | null;
  kind: HierarchyKind;
  name: string;
  deviceId: string | null;
  isTotal: boolean;
  sortOrder: number;
  /** Load icon for the one-line diagram (any kind may carry one; the editor offers it for area/feeder/meter). */
  icon?: HierarchyIcon;
  /** Nominal kV; supply and transformer only. */
  ratingKv?: number;
  /** Rated kVA; transformer only. */
  ratingKva?: number;
  /** Supply only: utility (the default when absent), generator or solar. */
  supplyType?: SupplyType;
  /** Name at the breaker on the one-line diagram, as typed (the server trims it); absent = not entered. */
  breakerName?: string;
  /** Transformer only; absent = not entered. */
  primaryWinding?: Winding;
  secondaryWinding?: Winding;
}

export type Nodes = readonly EditNode[];

/** Optional diagram fields, copied only when present so documents stay free of undefined keys. */
const extras = (n: {
  icon?: HierarchyIcon;
  ratingKv?: number;
  ratingKva?: number;
  supplyType?: SupplyType;
  breakerName?: string;
  primaryWinding?: Winding;
  secondaryWinding?: Winding;
}): Pick<
  EditNode,
  | 'icon'
  | 'ratingKv'
  | 'ratingKva'
  | 'supplyType'
  | 'breakerName'
  | 'primaryWinding'
  | 'secondaryWinding'
> => ({
  ...(n.icon !== undefined ? { icon: n.icon } : {}),
  ...(n.ratingKv !== undefined ? { ratingKv: n.ratingKv } : {}),
  ...(n.ratingKva !== undefined ? { ratingKva: n.ratingKva } : {}),
  ...(n.supplyType !== undefined ? { supplyType: n.supplyType } : {}),
  ...(n.breakerName !== undefined ? { breakerName: n.breakerName } : {}),
  ...(n.primaryWinding !== undefined ? { primaryWinding: n.primaryWinding } : {}),
  ...(n.secondaryWinding !== undefined ? { secondaryWinding: n.secondaryWinding } : {}),
});

/** A GET /hierarchy node as an editable node (drops the derived path and depth). */
export const toEditNodes = (nodes: readonly HierarchyNode[]): EditNode[] =>
  nodes.map((n) => ({
    id: n.id,
    parentId: n.parentId,
    kind: n.kind,
    name: n.name,
    deviceId: n.deviceId,
    isTotal: n.isTotal,
    sortOrder: n.sortOrder,
    ...extras(n),
  }));

/** Any document node (e.g. an imported file) as an editable node. */
export const fromDocNodes = (nodes: readonly HierarchyNodeInput[]): EditNode[] =>
  normalize(
    nodes.map((n, i) => ({
      id: n.id,
      parentId: n.parentId,
      kind: n.kind,
      name: n.name,
      deviceId: n.deviceId ?? null,
      isTotal: n.isTotal ?? false,
      sortOrder: n.sortOrder ?? i,
      ...extras(n),
    })),
  );

/** Siblings of a parent in display order. */
export function childrenOf(nodes: Nodes, parentId: string | null): EditNode[] {
  return nodes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => n.parentId === parentId)
    .sort((a, b) => a.n.sortOrder - b.n.sortOrder || a.i - b.i)
    .map(({ n }) => n);
}

/** Renumbers siblings to 0..n-1 in their current order. */
export function normalize(nodes: Nodes): EditNode[] {
  const order = new Map<string, number>();
  const parents = new Set(nodes.map((n) => n.parentId));
  for (const p of parents) childrenOf(nodes, p).forEach((c, i) => order.set(c.id, i));
  return nodes.map((n) => ({ ...n, sortOrder: order.get(n.id) ?? n.sortOrder }));
}

export const byId = (nodes: Nodes) => new Map(nodes.map((n) => [n.id, n]));

/** Ids of a node and everything below it. */
export function subtreeIds(nodes: Nodes, id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of nodes)
      if (n.parentId !== null && out.has(n.parentId) && !out.has(n.id)) {
        out.add(n.id);
        grew = true;
      }
  }
  return out;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

/** A unique id valid for HIERARCHY_NODE_ID_RE, derived from a name. */
export function newId(nodes: Nodes, base: string): string {
  const taken = new Set(nodes.map((n) => n.id));
  const root = slug(base) || 'node';
  let id = root;
  for (let i = 2; taken.has(id) || !HIERARCHY_NODE_ID_RE.test(id); i++) id = `${root}-${i}`;
  return id;
}

export const canContain = (parent: EditNode | undefined, kind: HierarchyKind): boolean =>
  !!parent && ALLOWED_CHILD_KINDS[parent.kind].includes(kind);

export interface Added {
  nodes: EditNode[];
  id: string;
}

export function addNode(
  nodes: Nodes,
  parentId: string | null,
  kind: HierarchyKind,
  name: string,
  deviceId: string | null = null,
): Added {
  const id = newId(nodes, kind === 'meter' && deviceId ? `m-${deviceId}` : name);
  const sortOrder = childrenOf(nodes, parentId).length;
  return {
    id,
    nodes: [...nodes, { id, parentId, kind, name, deviceId, isTotal: false, sortOrder }],
  };
}

export const renameNode = (nodes: Nodes, id: string, name: string): EditNode[] =>
  nodes.map((n) => (n.id === id ? { ...n, name } : n));

/** Removes the node and everything below it. Meters below it become unassigned again. */
export function removeNode(nodes: Nodes, id: string): EditNode[] {
  const gone = subtreeIds(nodes, id);
  return normalize(nodes.filter((n) => !gone.has(n.id)));
}

/** Another meter under the same parent is already the total. */
export function totalHolder(nodes: Nodes, id: string): EditNode | undefined {
  const me = nodes.find((n) => n.id === id);
  if (!me) return undefined;
  return nodes.find((n) => n.id !== id && n.parentId === me.parentId && n.isTotal);
}

/** Sets or clears (undefined) the load icon of a node. */
export const setIcon = (nodes: Nodes, id: string, icon: HierarchyIcon | undefined): EditNode[] =>
  nodes.map((n) => {
    if (n.id !== id) return n;
    const next: EditNode = { ...n };
    if (icon === undefined) delete next.icon;
    else next.icon = icon;
    return next;
  });

/** Sets or clears (undefined = utility) the supply type of a supply (F-2). */
export const setSupplyType = (
  nodes: Nodes,
  id: string,
  supplyType: SupplyType | undefined,
): EditNode[] =>
  nodes.map((n) => {
    if (n.id !== id) return n;
    const next: EditNode = { ...n };
    if (supplyType === undefined) delete next.supplyType;
    else next.supplyType = supplyType;
    return next;
  });

/** Sets or clears (undefined) a rating of a node. */
export const setRating = (
  nodes: Nodes,
  id: string,
  field: 'ratingKv' | 'ratingKva',
  value: number | undefined,
): EditNode[] =>
  nodes.map((n) => {
    if (n.id !== id) return n;
    const next: EditNode = { ...n };
    if (value === undefined) delete next[field];
    else next[field] = value;
    return next;
  });

/** Sets the breaker name as typed; blanks only removes it (not entered). */
export const setBreakerName = (nodes: Nodes, id: string, value: string): EditNode[] =>
  nodes.map((n) => {
    if (n.id !== id) return n;
    const next: EditNode = { ...n };
    if (value.trim() === '') delete next.breakerName;
    else next.breakerName = value;
    return next;
  });

/** Sets or clears (undefined = not entered) one winding of a transformer. */
export const setWinding = (
  nodes: Nodes,
  id: string,
  field: 'primaryWinding' | 'secondaryWinding',
  value: Winding | undefined,
): EditNode[] =>
  nodes.map((n) => {
    if (n.id !== id) return n;
    const next: EditNode = { ...n };
    if (value === undefined) delete next[field];
    else next[field] = value;
    return next;
  });

/**
 * Whether a node draws its own breaker on the one-line diagram. When not: why, and `at`, the id of the node that
 * holds the name instead (absent when several nodes or none qualify).
 */
export type BreakerPlace = { own: true } | { own: false; why: string; at?: string };

export function breakerPlace(nodes: Nodes, id: string): BreakerPlace {
  const map = byId(nodes);
  const me = map.get(id);
  if (!me) return { own: false, why: 'the node is not in the tree' };
  const transformersOf = (supply: EditNode) =>
    nodes.filter((n) => n.parentId === supply.id && n.kind === 'transformer');
  /** The diagram gives the site root's own children to the first supply without a transformer. */
  const bareSupply = (site: EditNode) =>
    childrenOf(nodes, site.id).find((n) => n.kind === 'supply' && transformersOf(n).length === 0);
  const elsewhere = (lead: string, at: EditNode | undefined, unknown: string): BreakerPlace => ({
    own: false,
    why: `${lead} ${at ? at.name || '(unnamed)' : unknown}`,
    ...(at ? { at: at.id } : {}),
  });
  switch (me.kind) {
    case 'meter': {
      if (!me.isTotal) return { own: true };
      const parent = me.parentId === null ? undefined : map.get(me.parentId);
      return elsewhere(
        'a meter marked Total has no breaker of its own, it is named on',
        parent?.kind === 'site' ? (bareSupply(parent) ?? parent) : parent,
        'its parent',
      );
    }
    case 'supply': {
      const under = transformersOf(me);
      if (under.length === 0) return { own: true };
      return elsewhere(
        'the breaker of this supply is named on',
        under.length === 1 ? under[0] : undefined,
        'its transformers',
      );
    }
    case 'site': {
      const lead = 'the incomer breaker is named on';
      const bare = bareSupply(me);
      if (bare) return elsewhere(lead, bare, '');
      if (!nodes.some((n) => n.kind === 'supply')) return { own: true };
      if (childrenOf(nodes, me.id).some((c) => c.kind !== 'supply')) return { own: true };
      const all = nodes.filter((n) => n.kind === 'transformer');
      return elsewhere(lead, all.length === 1 ? all[0] : undefined, 'the transformers');
    }
    default:
      return { own: true }; // area, feeder, transformer
  }
}

/** Breaker names the schema would reject (too long, control characters). Judged trimmed, as the server does. */
export function breakerProblems(nodes: Nodes): { nodeId: string; message: string }[] {
  const out: { nodeId: string; message: string }[] = [];
  for (const n of nodes) {
    const name = n.breakerName?.trim();
    if (!name) continue;
    if (name.length > BREAKER_NAME_MAX)
      out.push({
        nodeId: n.id,
        message: `Breaker name must be at most ${BREAKER_NAME_MAX} characters`,
      });
    if (BREAKER_NAME_FORBIDDEN_RE.test(name))
      out.push({ nodeId: n.id, message: 'Breaker name must not contain control characters' });
  }
  return out;
}

/** Whether the node kind takes the given rating. */
export const takesRating = (kind: HierarchyKind, field: 'ratingKv' | 'ratingKva'): boolean =>
  field === 'ratingKv' ? kind === 'supply' || kind === 'transformer' : kind === 'transformer';

/** Kinds that carry a load icon in the editor. */
export const takesIcon = (kind: HierarchyKind): boolean =>
  kind === 'area' || kind === 'feeder' || kind === 'meter';

/** Rating values the schema would reject (zero, negative, too large, not finite). */
export function ratingProblems(nodes: Nodes): { nodeId: string; message: string }[] {
  const out: { nodeId: string; message: string }[] = [];
  for (const n of nodes)
    for (const [field, label, unit] of [
      ['ratingKv', 'Rating', 'kV'],
      ['ratingKva', 'Rating', 'kVA'],
    ] as const) {
      const v = n[field];
      if (v === undefined) continue;
      if (!Number.isFinite(v) || v <= 0)
        out.push({ nodeId: n.id, message: `${label} (${unit}) must be greater than 0` });
      else if (v > HIERARCHY_RATING_MAX)
        out.push({
          nodeId: n.id,
          message: `${label} (${unit}) must be at most ${HIERARCHY_RATING_MAX.toLocaleString('en-US')}`,
        });
    }
  return out;
}

export const setTotal = (nodes: Nodes, id: string, isTotal: boolean): EditNode[] =>
  nodes.map((n) => (n.id === id ? { ...n, isTotal } : n));

export type MoveOp = 'up' | 'down' | 'indent' | 'outdent';

function siblingsOf(nodes: Nodes, id: string) {
  const me = nodes.find((n) => n.id === id);
  if (!me) return null;
  const sibs = childrenOf(nodes, me.parentId);
  return { me, sibs, at: sibs.findIndex((s) => s.id === id) };
}

/** Why a move is not possible, or null when it is. The reason is shown to the user. */
export function moveBlocked(nodes: Nodes, id: string, op: MoveOp): string | null {
  const s = siblingsOf(nodes, id);
  if (!s) return 'Select a node first';
  const { me, sibs, at } = s;
  if (me.parentId === null) return 'The site root cannot be moved';
  const map = byId(nodes);
  switch (op) {
    case 'up':
      return at > 0 ? null : 'Already first';
    case 'down':
      return at < sibs.length - 1 ? null : 'Already last';
    case 'indent': {
      const prev = sibs[at - 1];
      if (!prev) return 'Needs a sibling above to move into';
      return canContain(prev, me.kind) ? null : `A ${me.kind} cannot go inside ${prev.name}`;
    }
    case 'outdent': {
      const parent = map.get(me.parentId);
      const grand = parent?.parentId ? map.get(parent.parentId) : undefined;
      if (!grand) return 'Already at the top level';
      return canContain(grand, me.kind) ? null : `A ${me.kind} cannot go inside ${grand.name}`;
    }
  }
}

/** Moves a node. Returns the same array when the move is not allowed. */
export function moveNode(nodes: Nodes, id: string, op: MoveOp): EditNode[] {
  if (moveBlocked(nodes, id, op)) return nodes as EditNode[];
  const { me, sibs, at } = siblingsOf(nodes, id)!;
  const map = byId(nodes);
  if (op === 'up' || op === 'down') {
    const other = sibs[op === 'up' ? at - 1 : at + 1]!;
    return nodes.map((n) =>
      n.id === me.id
        ? { ...n, sortOrder: other.sortOrder }
        : n.id === other.id
          ? { ...n, sortOrder: me.sortOrder }
          : n,
    );
  }
  if (op === 'indent') {
    const prev = sibs[at - 1]!;
    const sortOrder = childrenOf(nodes, prev.id).length;
    return normalize(
      nodes.map((n) =>
        n.id === me.id ? { ...n, parentId: prev.id, sortOrder, isTotal: false } : n,
      ),
    );
  }
  // outdent: become the next sibling of the parent
  const parent = map.get(me.parentId!)!;
  const place = parent.sortOrder + 0.5;
  return normalize(
    nodes.map((n) =>
      n.id === me.id ? { ...n, parentId: parent.parentId, sortOrder: place, isTotal: false } : n,
    ),
  );
}

/** Drops a node under a new parent (drag and drop), at the end of its children. */
export function reparent(nodes: Nodes, id: string, parentId: string): EditNode[] {
  const me = nodes.find((n) => n.id === id);
  const parent = nodes.find((n) => n.id === parentId);
  if (!me || !parent || me.parentId === null || me.parentId === parentId)
    return nodes as EditNode[];
  if (!canContain(parent, me.kind) || subtreeIds(nodes, id).has(parentId))
    return nodes as EditNode[];
  const sortOrder = childrenOf(nodes, parentId).length;
  return normalize(
    nodes.map((n) => (n.id === id ? { ...n, parentId, sortOrder, isTotal: false } : n)),
  );
}

/** Canonical form used to tell whether the editor has unsaved changes. */
export function signature(nodes: Nodes): string {
  const flat = normalize(nodes)
    .map((n) => [
      n.id,
      n.parentId,
      n.kind,
      n.name.trim(),
      n.deviceId,
      n.isTotal,
      n.sortOrder,
      n.icon ?? null,
      n.ratingKv ?? null,
      n.ratingKva ?? null,
      n.supplyType ?? null,
      n.breakerName?.trim() || null,
      n.primaryWinding ?? null,
      n.secondaryWinding ?? null,
    ])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return JSON.stringify(flat);
}

/** What differs between your tree and the latest saved one, as node names, for the conflict review. */
export function diffNodes(mine: Nodes, theirs: Nodes) {
  const a = byId(mine);
  const b = byId(theirs);
  const sameFields = (x: EditNode, y: EditNode) =>
    x.parentId === y.parentId &&
    x.kind === y.kind &&
    x.name.trim() === y.name.trim() &&
    x.deviceId === y.deviceId &&
    x.isTotal === y.isTotal &&
    x.icon === y.icon &&
    x.ratingKv === y.ratingKv &&
    x.ratingKva === y.ratingKva &&
    x.supplyType === y.supplyType &&
    (x.breakerName?.trim() || '') === (y.breakerName?.trim() || '') &&
    x.primaryWinding === y.primaryWinding &&
    x.secondaryWinding === y.secondaryWinding;
  return {
    /** Only in your edits. */
    onlyMine: mine.filter((n) => !b.has(n.id)).map((n) => n.name),
    /** Only in the latest saved version (someone else added it, or you deleted it). */
    onlyTheirs: theirs.filter((n) => !a.has(n.id)).map((n) => n.name),
    /** Present in both but renamed, moved or re-assigned. */
    changed: mine.filter((n) => b.has(n.id) && !sameFields(n, b.get(n.id)!)).map((n) => n.name),
  };
}
