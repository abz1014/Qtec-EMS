import { PageHead } from '@/features/setup/v2/PageHead';
import {
  DEFAULT_SUPPLY_TYPE,
  HIERARCHY_ICONS,
  SUPPLY_TYPES,
  validateHierarchy,
  WINDINGS,
  type HierarchyDoc,
  type HierarchyIcon,
  type HierarchyIssue,
  type HierarchyKind,
  type HierarchyResponse,
  type SupplyType,
  type Winding,
} from '@qtech-ems/contracts';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useDisabledReason } from '@/app/auth';
import { Button, Dialog, EmptyState, Field, Panel, Pill, Skeleton, TextInput } from '@/design';
import { LoadIcon } from '@/design/icons';
import { errorText } from '@/features/account/errors';
import { ApiError, api } from '@/shared/api/client';
import { hierarchyKey, useHierarchy, useSaveHierarchy } from '@/shared/hierarchy';
import { useActiveSite } from '@/shared/site';
import '../setup.css';
import './iconPicker.css';
import { ConflictPanel, type ConflictState } from './ConflictPanel';
import { HistoryDialog } from './HistoryDialog';
import { ImportDialog } from './ImportDialog';
import { MaxKwFields, type MaxKwDrafts } from './MaxKwFields';
import { RetiredDate } from './RetiredDate';
import { WiringField } from './WiringField';
import {
  addNode,
  breakerPlace,
  breakerProblems,
  byId,
  canContain,
  childrenOf,
  diffNodes,
  fromDocNodes,
  moveBlocked,
  moveNode,
  newId,
  removeNode,
  reparent,
  ratingProblems,
  setBreakerName,
  setIcon,
  setSupplyType,
  setWinding,
  setRating,
  setTotal,
  signature,
  subtreeIds,
  takesIcon,
  takesRating,
  toEditNodes,
  totalHolder,
  type EditNode,
  type MoveOp,
} from './tree';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

interface Problem {
  nodeId?: string;
  message: string;
}

const KIND_LABEL: Record<HierarchyKind, string> = {
  site: 'Site',
  area: 'Area',
  feeder: 'Feeder',
  meter: 'Meter',
  supply: 'Supply',
  transformer: 'Transformer',
};

const SUPPLY_TYPE_LABEL: Record<SupplyType, string> = {
  utility: 'Utility (grid)',
  generator: 'Generator',
  solar: 'Solar',
};

const WINDING_LABEL: Record<Winding, string> = { delta: 'Delta', star: 'Star' };

const WINDING_FIELDS = [
  ['primaryWinding', 'Primary winding'],
  ['secondaryWinding', 'Secondary winding'],
] as const;

const ICON_LABEL: Record<HierarchyIcon, string> = {
  motor: 'Motor',
  process: 'Process',
  fan: 'Fan',
  pump: 'Pump',
  lighting: 'Lighting',
  building: 'Building',
  generic: 'Generic',
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function detailsOf(e: unknown): Record<string, unknown> {
  return e instanceof ApiError && e.body?.details && typeof e.body.details === 'object'
    ? (e.body.details as Record<string, unknown>)
    : {};
}

/** Page: waits for the site list and the hierarchy, then mounts the editor on that snapshot. */
export function HierarchyPage({ v2 = false }: { v2?: boolean } = {}) {
  const { site, siteId, isLoading } = useActiveSite();
  const h = useHierarchy(siteId);
  return (
    <div
      className={
        v2 ? 'grid grid-cols-[minmax(0,1fr)] gap-4' : 'grid grid-cols-[minmax(0,1fr)] gap-4 pt-4'
      }
    >
      <PageHead
        v2={v2}
        title="Hierarchy"
        legacyRow="flex flex-wrap items-baseline gap-x-3 gap-y-1"
        extra={site && <span className="text-sm text-muted">{site.name}</span>}
      />
      {(isLoading || h.isLoading || (!siteId && !h.isError)) && <Skeleton height={240} />}
      {h.isError && (
        <p role="alert" className="text-sm text-bad-text">
          Could not load the hierarchy.
        </p>
      )}
      {siteId && h.data && (
        <HierarchyEditor key={siteId} hierarchy={h.data} siteName={site?.name ?? siteId} />
      )}
    </div>
  );
}

export function HierarchyEditor({
  hierarchy,
  siteName,
}: {
  hierarchy: HierarchyResponse;
  siteName: string;
}) {
  const siteId = hierarchy.siteId;
  const qc = useQueryClient();
  const save = useSaveHierarchy(siteId);
  const writeReason = useDisabledReason('hierarchy.write');
  const writable = writeReason === null;

  const once = useOneAtATime();
  const [server, setServer] = useState(hierarchy);
  const [nodes, setNodes] = useState<EditNode[]>(() => toEditNodes(hierarchy.nodes));
  const [baseSig, setBaseSig] = useState(() => signature(toEditNodes(hierarchy.nodes)));
  const [rev, setRev] = useState(hierarchy.revision);
  const [selected, setSelected] = useState<string | null>(null);
  /** Bumped when the tree is replaced from outside (reload, take theirs, restore, import): rating text resyncs. */
  const [syncGen, setSyncGen] = useState(0);
  /** Rating boxes whose text is not a number: Save is blocked until they are fixed or cleared. */
  const [ratingBadIds, setRatingBadIds] = useState<ReadonlySet<string>>(new Set());
  const setRatingBad = useCallback((id: string, bad: boolean) => {
    setRatingBadIds((cur) => {
      if (cur.has(id) === bad) return cur;
      const next = new Set(cur);
      if (bad) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const [serverIssues, setServerIssues] = useState<HierarchyIssue[]>([]);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'import' | 'history' | 'delete' | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const nameBox = useRef<HTMLDivElement>(null);
  const nameInput = () => nameBox.current?.querySelector('input') ?? null;
  const treeRef = useRef<HTMLUListElement>(null);
  const focusName = useRef(false);

  const dirty = signature(nodes) !== baseSig;
  /** Max kW values typed and not yet saved, per device: kept while other nodes are looked at. */
  const [kwDrafts, setKwDrafts] = useState<Record<string, MaxKwDrafts>>({});
  const kwUnsavedIds = Object.keys(kwDrafts).filter((id) => Object.keys(kwDrafts[id]!).length > 0);
  const kwUnsaved = kwUnsavedIds.length > 0;

  const adopt = useCallback((res: HierarchyResponse) => {
    const n = toEditNodes(res.nodes);
    setServer(res);
    setNodes(n);
    setBaseSig(signature(n));
    setRev(res.revision);
    setSyncGen((g) => g + 1);
    setSelected((s) =>
      s && n.some((x) => x.id === s) ? s : (n.find((x) => x.parentId === null)?.id ?? null),
    );
    setServerIssues([]);
    setConflict(null);
    setSaveError(null);
  }, []);

  // Leaving with unsaved edits asks first (browser level; in-app links are not intercepted).
  useEffect(() => {
    if (!dirty && !kwUnsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, kwUnsaved]);

  useEffect(() => {
    if (selected === null && nodes.length > 0)
      setSelected(nodes.find((n) => n.parentId === null)?.id ?? null);
  }, [nodes, selected]);

  useEffect(() => {
    if (focusName.current) {
      focusName.current = false;
      nameInput()?.focus();
      nameInput()?.select();
    }
  });

  /** Devices the editor knows: placed ones, unassigned, retired. */
  const devices = useMemo(() => {
    const m = new Map<string, { name: string; enabled: boolean }>();
    for (const n of server.nodes)
      if (n.deviceId) m.set(n.deviceId, { name: n.name, enabled: true });
    for (const d of server.unassigned) m.set(d.id, { name: d.name, enabled: true });
    for (const d of server.retired) m.set(d.id, { name: d.name, enabled: false });
    return m;
  }, [server]);

  /** Every retired meter with no date, placed in the tree or not. */
  const undated = [...hierarchy.retired, ...(hierarchy.retiredUnplaced ?? [])].filter(
    // null = no date; absent = this database keeps no dates (SQL Server), so none can be missing
    (d) => d.retiredAt === null,
  );
  // from the freshly loaded hierarchy, so a date just saved leaves the list
  const undatedNote = undated.length > 0 && (
    <p className="m-0 mb-1 text-sm text-bad-text" data-testid="retired-undated">
      No retirement date, so not counted in any total: {undated.map((d) => d.name).join(', ')}.
    </p>
  );

  const placed = useMemo(
    () => new Set(nodes.map((n) => n.deviceId).filter((d): d is string => d !== null)),
    [nodes],
  );
  const unassigned = useMemo(
    () => [...devices].filter(([id, d]) => d.enabled && !placed.has(id)),
    [devices, placed],
  );
  const retired = useMemo(
    () => nodes.filter((n) => n.deviceId && devices.get(n.deviceId)?.enabled === false),
    [nodes, devices],
  );
  const retiredIds = useMemo(() => new Set(retired.map((n) => n.id)), [retired]);

  const problems = useMemo(() => {
    const doc = { siteId, nodes };
    const known = new Map([...devices.keys()].map((id) => [id, { siteId }]));
    const list: Problem[] = [...validateHierarchy(doc, { devices: known }), ...serverIssues].map(
      (i) => ({ nodeId: i.nodeId, message: i.message }),
    );
    for (const n of nodes)
      if (!n.name.trim()) list.push({ nodeId: n.id, message: 'Name is required' });
    list.push(...ratingProblems(nodes), ...breakerProblems(nodes));
    // The same finding from the browser and the server is shown once.
    const seen = new Set<string>();
    return list.filter((p) => {
      const k = `${p.nodeId}|${p.message}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [siteId, nodes, devices, serverIssues]);
  const problemsByNode = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const p of problems)
      if (p.nodeId) m.set(p.nodeId, [...(m.get(p.nodeId) ?? []), p.message]);
    return m;
  }, [problems]);
  const generalProblems = problems.filter(
    (p) => !p.nodeId || !nodes.some((n) => n.id === p.nodeId),
  );

  const map = useMemo(() => byId(nodes), [nodes]);
  const sel = selected ? map.get(selected) : undefined;
  const place = sel ? breakerPlace(nodes, sel.id) : undefined;
  /** The node that holds the breaker name of a node that draws none. */
  const holderNode = place && !place.own && place.at ? map.get(place.at) : undefined;
  const holderName = holderNode ? holderNode.name || '(unnamed)' : 'its parent';

  // Rows in display order, plus anything not reachable from the root (e.g. a bad import).
  const { rows, detached } = useMemo(() => {
    const out: { node: EditNode; depth: number }[] = [];
    const seen = new Set<string>();
    const walk = (n: EditNode, depth: number) => {
      if (seen.has(n.id)) return;
      seen.add(n.id);
      out.push({ node: n, depth });
      for (const c of childrenOf(nodes, n.id)) walk(c, depth + 1);
    };
    for (const r of nodes.filter((n) => n.parentId === null)) walk(r, 0);
    const lost = nodes.filter((n) => !seen.has(n.id));
    return { rows: out, detached: lost };
  }, [nodes]);

  const edit = (next: EditNode[], select?: string) => {
    setNodes(next);
    setServerIssues([]);
    setSaveError(null);
    setNote(null);
    if (select) setSelected(select);
  };

  const add = (kind: HierarchyKind, deviceId: string | null = null, name?: string) => {
    if (!sel) return;
    const label = name ?? `New ${kind}`;
    const r = addNode(nodes, sel.id, kind, label, deviceId);
    edit(r.nodes, r.id);
    if (!deviceId) focusName.current = true;
  };

  const createRoot = () => {
    const id = newId([], siteId);
    edit(
      [
        {
          id,
          parentId: null,
          kind: 'site',
          name: siteName,
          deviceId: null,
          isTotal: false,
          sortOrder: 0,
        },
      ],
      id,
    );
  };

  const move = (op: MoveOp) => {
    if (selected) edit(moveNode(nodes, selected, op));
  };

  const doDelete = () => {
    if (!sel || sel.parentId === null) return;
    const parent = sel.parentId;
    edit(removeNode(nodes, sel.id), parent);
    setDialog(null);
    treeRef.current?.focus();
  };
  const askDelete = () => {
    if (!sel || sel.parentId === null) return;
    if (subtreeIds(nodes, sel.id).size > 1) setDialog('delete');
    else doDelete();
  };

  const addReason = (kind: HierarchyKind): string | null => {
    if (writeReason) return writeReason;
    if (!sel) return 'Select a node first';
    return canContain(sel, kind) ? null : `A ${kind} cannot go inside a ${sel.kind}`;
  };
  const moveReason = (op: MoveOp) =>
    writeReason ?? (selected ? moveBlocked(nodes, selected, op) : 'Select a node first');
  const deleteReason =
    writeReason ??
    (!sel
      ? 'Select a node first'
      : sel.parentId === null
        ? 'The site root cannot be deleted'
        : null);
  const saveReason =
    writeReason ??
    (ratingBadIds.size > 0
      ? 'Fix the rating (a number) or clear it first'
      : problems.length > 0
        ? `Fix ${plural(problems.length, 'problem')} first`
        : !dirty
          ? 'No changes to save'
          : null);

  const doSave = () =>
    once(async () => {
      if (saveReason || busy) return;
      setSaveError(null);
      setNote(null);
      try {
        const doc: HierarchyDoc = { siteId, nodes: nodes.map((n) => ({ ...n })) };
        const res = await save.mutateAsync({ doc, revision: rev });
        adopt(res);
        setNote(`Saved as revision ${res.revision}.`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          const current = Number(detailsOf(e).currentRevision ?? rev);
          const c: ConflictState = { currentRevision: current };
          setConflict(c);
          // Who and when are best effort: the history may be unreadable.
          api
            .hierarchyRevisions(siteId, 1)
            .then((l) => setConflict((cur) => (cur ? { ...cur, latest: l[0] } : cur)))
            .catch(() => undefined);
        } else if (e instanceof ApiError && e.status === 422) {
          const raw = detailsOf(e).issues;
          const issues = Array.isArray(raw) ? (raw as HierarchyIssue[]) : [];
          setServerIssues(issues);
          // with no issues nothing is marked on the tree: the server's sentence is the only reason
          setSaveError(
            issues.length > 0
              ? 'The server rejected the hierarchy. Problems are marked on the tree.'
              : e.body?.message
                ? errorText(e)
                : 'The server refused the change and gave no reason.',
          );
        } else if (e instanceof ApiError && e.status === 400) {
          setSaveError(`The server could not read the hierarchy: ${errorText(e)}`);
        } else {
          setSaveError(errorText(e));
        }
      }
    });

  const latest = () =>
    qc.fetchQuery({
      queryKey: hierarchyKey(siteId),
      queryFn: ({ signal }) => api.hierarchy(siteId, signal),
      staleTime: 0,
    });

  const reload = async () => {
    setBusy(true);
    try {
      adopt(await latest());
      setNote('Loaded the latest saved version.');
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const review = async () => {
    setBusy(true);
    try {
      const theirs = await latest();
      setConflict((c) => (c ? { ...c, diff: diffNodes(nodes, toEditNodes(theirs.nodes)) } : c));
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const overwrite = () => {
    if (!conflict) return;
    setRev(conflict.currentRevision);
    setConflict(null);
    setNote(
      `Now based on revision ${conflict.currentRevision}. Press Save to overwrite it with your edits.`,
    );
  };

  const restore = async (doc: HierarchyDoc) => {
    const res = await save.mutateAsync({ doc, revision: rev });
    adopt(res);
    setNote(`Restored. Saved as revision ${res.revision}.`);
  };

  const exportJson = () => {
    const doc = { siteId, nodes: nodes.map((n) => ({ ...n })) };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `hierarchy-${siteId}-rev${rev}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const i = rows.findIndex((r) => r.node.id === selected);
    const go = (j: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, j))];
      if (r) setSelected(r.node.id);
    };
    if (e.altKey && writable) {
      const op = (
        { ArrowUp: 'up', ArrowDown: 'down', ArrowRight: 'indent', ArrowLeft: 'outdent' } as const
      )[e.key as 'ArrowUp'];
      if (op) {
        e.preventDefault();
        move(op);
      }
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        go(i + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        go(i - 1);
        break;
      case 'Home':
        e.preventDefault();
        go(0);
        break;
      case 'End':
        e.preventDefault();
        go(rows.length - 1);
        break;
      case 'F2':
        if (writable) {
          e.preventDefault();
          nameInput()?.focus();
        }
        break;
      case 'Delete':
        if (writable && !deleteReason) {
          e.preventDefault();
          askDelete();
        }
        break;
    }
  };

  const parentName = sel?.parentId ? map.get(sel.parentId)?.name : undefined;
  const holder = sel && sel.kind === 'meter' ? totalHolder(nodes, sel.id) : undefined;
  const totalReason =
    writeReason ??
    (holder && !sel?.isTotal ? `"${holder.name}" is already the total meter here` : null);

  const rowView = (n: EditNode, depth: number) => {
    const msgs = problemsByNode.get(n.id) ?? [];
    const dev = n.deviceId ? devices.get(n.deviceId) : undefined;
    const draggable = writable && n.parentId !== null;
    return (
      <li key={n.id} role="none" className="q-hed-item">
        <div
          role="treeitem"
          id={`hed-${n.id}`}
          aria-level={depth + 1}
          aria-selected={n.id === selected}
          className={`q-hed-row${n.id === selected ? ' sel' : ''}${overId === n.id ? ' over' : ''}`}
          style={{ paddingInlineStart: 8 + depth * 18 }}
          draggable={draggable}
          onClick={() => {
            setSelected(n.id);
            treeRef.current?.focus();
          }}
          onDragStart={() => setDragId(n.id)}
          onDragEnd={() => {
            setDragId(null);
            setOverId(null);
          }}
          onDragOver={(e) => {
            if (dragId && dragId !== n.id) {
              e.preventDefault();
              setOverId(n.id);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (dragId && writable) edit(reparent(nodes, dragId, n.id), dragId);
            setDragId(null);
            setOverId(null);
          }}
        >
          <span className="q-hed-kind">{KIND_LABEL[n.kind]}</span>
          <span className="q-hed-name font-medium">{n.name || '(unnamed)'}</span>
          {n.deviceId && (
            <span className="q-hed-sub">
              {dev && dev.name !== n.name ? `${n.deviceId} (${dev.name})` : n.deviceId}
            </span>
          )}
          {(n.ratingKv !== undefined || n.ratingKva !== undefined) && (
            <span className="q-hed-sub">
              {[
                n.ratingKv !== undefined ? `${n.ratingKv} kV` : null,
                n.ratingKva !== undefined ? `${n.ratingKva} kVA` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
          {n.breakerName?.trim() && <span className="q-hed-sub">{n.breakerName}</span>}
          {n.isTotal && <Pill tone="info">Total</Pill>}
          {retiredIds.has(n.id) && (
            <Pill tone="warn" shape>
              Retired
            </Pill>
          )}
          {msgs.length > 0 && (
            <Pill tone="bad" shape>
              {plural(msgs.length, 'problem')}
            </Pill>
          )}
        </div>
        {msgs.length > 0 && (
          <ul className="q-hed-issues" aria-label={`Problems with ${n.name || n.id}`}>
            {msgs.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone="nd">{rev === 0 ? 'Not saved yet' : `Revision ${rev}`}</Pill>
        {dirty && (
          <Pill tone="warn" shape>
            Unsaved changes
          </Pill>
        )}
        {kwUnsaved && (
          <Pill tone="warn" shape>
            Unsaved Max kW settings:{' '}
            {kwUnsavedIds.map((id) => devices.get(id)?.name ?? id).join(', ')}
          </Pill>
        )}
        <div className="q-hed-actions ml-auto">
          <Button size="sm" onClick={() => setDialog('history')}>
            History
          </Button>
          <Button size="sm" onClick={exportJson} disabled={nodes.length === 0}>
            Export JSON
          </Button>
          <Button
            size="sm"
            onClick={() => setDialog('import')}
            disabledReason={writeReason ?? undefined}
          >
            Import JSON
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              adopt(server);
              setNote(null);
            }}
            disabledReason={
              writeReason ?? (dirty || ratingBadIds.size > 0 ? undefined : 'No changes to discard')
            }
          >
            Discard changes
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={doSave}
            disabled={save.isPending}
            disabledReason={saveReason ?? undefined}
          >
            {save.isPending ? 'Saving...' : 'Save'}
          </Button>
        </div>
      </div>

      {writeReason && (
        <p role="status" className="q-hed-readonly m-0">
          <b>{writeReason}.</b> You can look at the hierarchy and export it, but not edit it.
        </p>
      )}
      {note && (
        <p role="status" className="m-0 text-sm text-muted">
          {note}
        </p>
      )}
      {saveError && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          {saveError}
        </p>
      )}
      {conflict && (
        <ConflictPanel
          conflict={conflict}
          editingRevision={rev}
          busy={busy}
          onReload={reload}
          onReview={review}
          onOverwrite={overwrite}
        />
      )}
      {generalProblems.length > 0 && (
        <div role="alert" className="q-hed-notice bad">
          <b>{plural(generalProblems.length, 'problem')} to fix before saving</b>
          <ul className="m-0 list-disc pl-5 text-sm">
            {generalProblems.map((p) => (
              <li key={`${p.nodeId}|${p.message}`}>{p.message}</li>
            ))}
          </ul>
        </div>
      )}

      {nodes.length === 0 ? (
        <Panel>
          {undatedNote}
          <EmptyState
            title="No hierarchy yet"
            description="Start with the site, then add areas and feeders and place your meters. Names are yours to choose."
            action={
              <div className="mt-3">
                <Button
                  variant="primary"
                  onClick={createRoot}
                  disabledReason={writeReason ?? undefined}
                >
                  Create site root
                </Button>
              </div>
            }
          />
        </Panel>
      ) : (
        <div className="q-hed">
          <Panel title="Tree">
            <div className="q-hed-bar" role="toolbar" aria-label="Edit tree">
              <Button
                size="sm"
                onClick={() => add('area')}
                disabledReason={addReason('area') ?? undefined}
              >
                Add area
              </Button>
              <Button
                size="sm"
                onClick={() => add('feeder')}
                disabledReason={addReason('feeder') ?? undefined}
              >
                Add feeder
              </Button>
              <Button
                size="sm"
                onClick={() => add('supply')}
                disabledReason={addReason('supply') ?? undefined}
              >
                Add supply
              </Button>
              <Button
                size="sm"
                onClick={() => add('transformer')}
                disabledReason={addReason('transformer') ?? undefined}
              >
                Add transformer
              </Button>
              <span className="sep" aria-hidden="true" />
              <Button
                size="sm"
                onClick={() => move('up')}
                disabledReason={moveReason('up') ?? undefined}
              >
                Move up
              </Button>
              <Button
                size="sm"
                onClick={() => move('down')}
                disabledReason={moveReason('down') ?? undefined}
              >
                Move down
              </Button>
              <Button
                size="sm"
                onClick={() => move('indent')}
                disabledReason={moveReason('indent') ?? undefined}
              >
                Indent
              </Button>
              <Button
                size="sm"
                onClick={() => move('outdent')}
                disabledReason={moveReason('outdent') ?? undefined}
              >
                Outdent
              </Button>
              <span className="sep" aria-hidden="true" />
              <Button size="sm" onClick={askDelete} disabledReason={deleteReason ?? undefined}>
                Delete
              </Button>
            </div>
            <ul
              ref={treeRef}
              role="tree"
              aria-label="Hierarchy"
              tabIndex={0}
              aria-activedescendant={selected ? `hed-${selected}` : undefined}
              className="q-hed-tree"
              onKeyDown={onKeyDown}
            >
              {rows.map((r) => rowView(r.node, r.depth))}
              {detached.length > 0 && (
                <li role="none" className="q-hed-sub px-2 pt-2">
                  Not connected to the site:
                </li>
              )}
              {detached.map((n) => rowView(n, 0))}
            </ul>
            <p className="q-hed-sub m-0 mt-2">
              Arrow keys select. Alt+Arrow moves the selected node (up, down, indent, outdent). F2
              renames, Delete removes. You can also drag a node onto a new parent.
            </p>
          </Panel>

          <div className="q-hed-side">
            <Panel title="Selected node">
              {sel ? (
                <div className="grid gap-3">
                  <div ref={nameBox}>
                    <Field label="Name" error={!sel.name.trim() ? 'Name is required' : undefined}>
                      <TextInput
                        value={sel.name}
                        readOnly={!writable}
                        onChange={(e) =>
                          edit(
                            nodes.map((n) =>
                              n.id === sel.id ? { ...n, name: e.target.value } : n,
                            ),
                          )
                        }
                      />
                    </Field>
                  </div>
                  <p className="m-0 text-sm text-muted">
                    {KIND_LABEL[sel.kind]}
                    {sel.deviceId && (
                      <> · device {devices.get(sel.deviceId)?.name ?? sel.deviceId}</>
                    )}
                    {parentName && <> · inside {parentName}</>}
                  </p>
                  {place && (place.own || sel.breakerName !== undefined) && (
                    <Field
                      key={`${sel.id}-breaker`}
                      label="Breaker name"
                      hint={`Example: Q1. Name of the breaker on the one-line diagram.${
                        sel.kind === 'transformer'
                          ? ' For a transformer this is the breaker below it, the incomer.'
                          : ''
                      }${place.own ? '' : ` Not used on the diagram: ${place.why}.`}`}
                      error={breakerProblems([sel])[0]?.message}
                    >
                      <TextInput
                        value={sel.breakerName ?? ''}
                        readOnly={!writable}
                        onChange={(e) => edit(setBreakerName(nodes, sel.id, e.target.value))}
                      />
                    </Field>
                  )}
                  {sel.kind === 'meter' && sel.isTotal && sel.breakerName === undefined && (
                    <p className="q-hed-sub m-0">Breaker name: entered on {holderName}.</p>
                  )}
                  {takesRating(sel.kind, 'ratingKv') && (
                    <RatingField
                      key={`${sel.id}-kv`}
                      id={`${sel.id}-kv`}
                      onValidity={setRatingBad}
                      syncKey={syncGen}
                      label="Rating (kV)"
                      value={sel.ratingKv}
                      readOnly={!writable}
                      onChange={(v) => edit(setRating(nodes, sel.id, 'ratingKv', v))}
                    />
                  )}
                  {takesRating(sel.kind, 'ratingKva') && (
                    <RatingField
                      key={`${sel.id}-kva`}
                      id={`${sel.id}-kva`}
                      onValidity={setRatingBad}
                      syncKey={syncGen}
                      label="Rating (kVA)"
                      value={sel.ratingKva}
                      readOnly={!writable}
                      onChange={(v) => edit(setRating(nodes, sel.id, 'ratingKva', v))}
                    />
                  )}
                  {sel.kind === 'supply' && (
                    <label className="flex items-center gap-2 text-sm">
                      Supply type
                      <select
                        className="q-input"
                        value={sel.supplyType ?? DEFAULT_SUPPLY_TYPE}
                        disabled={!writable}
                        onChange={(e) =>
                          edit(setSupplyType(nodes, sel.id, e.target.value as SupplyType))
                        }
                      >
                        {SUPPLY_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {SUPPLY_TYPE_LABEL[t]}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {sel.kind === 'supply' && (
                    <span className="q-hed-sub">
                      Only incomers on a utility supply count for billing demand. Generator and
                      solar supplies never do. Not used by the screens, reports, cost or alarms yet;
                      they switch in the next update.
                    </span>
                  )}
                  {sel.kind === 'transformer' && (
                    <>
                      {WINDING_FIELDS.map(([field, label]) => (
                        <label key={field} className="flex items-center gap-2 text-sm">
                          {label}
                          <select
                            className="q-input"
                            value={sel[field] ?? ''}
                            disabled={!writable}
                            aria-describedby="hed-winding-hint"
                            onChange={(e) =>
                              edit(
                                setWinding(
                                  nodes,
                                  sel.id,
                                  field,
                                  (e.target.value || undefined) as Winding | undefined,
                                ),
                              )
                            }
                          >
                            <option value="">Not entered</option>
                            {WINDINGS.map((w) => (
                              <option key={w} value={w}>
                                {WINDING_LABEL[w]}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                      <span id="hed-winding-hint" className="q-hed-sub">
                        As on the nameplate.
                      </span>
                    </>
                  )}
                  {takesIcon(sel.kind) && (
                    <IconPicker
                      value={sel.icon}
                      disabled={!writable}
                      onChange={(icon) => edit(setIcon(nodes, sel.id, icon))}
                    />
                  )}
                  {sel.kind === 'meter' && (
                    <>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={sel.isTotal}
                          disabled={!!totalReason}
                          aria-describedby="hed-total-hint"
                          onChange={(e) => edit(setTotal(nodes, sel.id, e.target.checked))}
                        />
                        Measures the total of {parentName ?? 'its parent'}
                      </label>
                      <span id="hed-total-hint" className="q-hed-sub">
                        {totalReason ?? 'At most one meter per parent can be its total.'}
                      </span>
                      {sel.deviceId && (
                        <WiringField key={sel.deviceId} deviceId={sel.deviceId} name={sel.name} />
                      )}
                      {sel.deviceId && (
                        <MaxKwFields
                          key={`${sel.deviceId}-kw`}
                          deviceId={sel.deviceId}
                          name={sel.name}
                          drafts={kwDrafts[sel.deviceId] ?? {}}
                          onDrafts={(change) => {
                            const id = sel.deviceId!;
                            setKwDrafts((all) => ({ ...all, [id]: change(all[id] ?? {}) }));
                          }}
                        />
                      )}
                    </>
                  )}
                </div>
              ) : (
                <p className="m-0 text-sm text-muted">Select a node in the tree.</p>
              )}
            </Panel>

            <Panel title={`Unassigned meters (${unassigned.length})`}>
              {unassigned.length === 0 ? (
                <p className="m-0 text-sm text-muted">Every enabled meter is placed in the tree.</p>
              ) : (
                <>
                  <p className="q-hed-sub m-0 mb-1">
                    {sel && canContain(sel, 'meter')
                      ? `Place goes inside "${sel.name}".`
                      : 'Select a site, transformer, area or feeder to place a meter inside it.'}
                  </p>
                  <ul className="m-0 list-none p-0">
                    {unassigned.map(([id, d]) => (
                      <li key={id} className="q-hed-device">
                        <span className="n text-sm">{d.name}</span>
                        <Button
                          size="sm"
                          aria-label={`Place ${d.name}`}
                          onClick={() => add('meter', id, d.name)}
                          disabledReason={addReason('meter') ?? undefined}
                        >
                          Place
                        </Button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Panel>

            <Panel title={`Retired meters (${retired.length})`}>
              {undatedNote}
              {retired.length === 0 ? (
                <p className="m-0 text-sm text-muted">No placed meter has been retired.</p>
              ) : (
                <>
                  <p className="q-hed-sub m-0 mb-1">
                    These meters were removed from the collector configuration. They keep their
                    place so history stays complete. A retired meter counts in totals only for the
                    time before its retirement date; with no date it is not counted.
                  </p>
                  <ul className="m-0 list-none p-0">
                    {retired.map((n) => (
                      <li key={n.id} className="q-hed-device">
                        <span className="n text-sm">{n.name}</span>
                        <Button
                          size="sm"
                          aria-label={`Show ${n.name}`}
                          onClick={() => setSelected(n.id)}
                        >
                          Show
                        </Button>
                        {n.deviceId && (
                          <RetiredDate
                            deviceId={n.deviceId}
                            name={n.name}
                            siteId={siteId}
                            retiredAt={
                              server.retired.find((r) => r.id === n.deviceId)?.retiredAt ?? null
                            }
                            supported={
                              server.retired.find((r) => r.id === n.deviceId)?.retiredAt !==
                              undefined
                            }
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {(server.retiredUnplaced ?? []).map((d) => (
                <p key={d.id} className="m-0 text-sm text-bad-text">
                  Retired meter not placed in the tree: {d.name}
                </p>
              ))}
            </Panel>
          </div>
        </div>
      )}

      {dialog === 'import' && (
        <ImportDialog
          siteId={siteId}
          onClose={() => setDialog(null)}
          onImport={(doc, n) => {
            edit(fromDocNodes(doc.nodes));
            setSyncGen((g) => g + 1);
            setSelected(null);
            setNote(n ?? 'Imported. Review the tree, then press Save.');
          }}
        />
      )}
      {dialog === 'history' && (
        <HistoryDialog
          siteId={siteId}
          currentRevision={rev}
          restoreReason={writeReason}
          dirty={dirty}
          onRestore={restore}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'delete' && sel && (
        <DeleteConfirm
          name={sel.name}
          count={subtreeIds(nodes, sel.id).size - 1}
          onCancel={() => setDialog(null)}
          onConfirm={doDelete}
        />
      )}
    </div>
  );
}

/**
 * Numeric rating box: keeps what the user typed and reports a number (undefined when emptied). Text that is
 * not a number is reported through `onValidity` so the page blocks Save. When the value changes from
 * outside (import, take theirs, restore, reload) the text follows it. Bad text lives only in the box: when
 * another node is selected the box unmounts, the text is dropped and the node keeps its last valid value.
 */
export function RatingField({
  id,
  label,
  value,
  readOnly,
  onChange,
  onValidity,
  syncKey,
}: {
  id: string;
  label: string;
  value: number | undefined;
  readOnly: boolean;
  onChange: (v: number | undefined) => void;
  onValidity: (id: string, bad: boolean) => void;
  /** Changes when the page replaced the whole tree: the text then follows `value` even if it is equal. */
  syncKey?: number;
}) {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  const emitted = useRef(value);
  const seenKey = useRef(syncKey);
  useEffect(() => {
    const replaced = seenKey.current !== syncKey;
    seenKey.current = syncKey;
    if (replaced || value !== emitted.current) {
      emitted.current = value;
      setText(value === undefined ? '' : String(value));
    }
  }, [value, syncKey]);
  const bad = text.trim() !== '' && !Number.isFinite(Number(text));
  useEffect(() => {
    onValidity(id, bad);
    return () => onValidity(id, false);
  }, [id, bad, onValidity]);
  return (
    <Field
      label={label}
      error={bad ? 'Enter a number' : undefined}
      hint={label.includes('kVA') ? 'Rated power of the transformer.' : 'Nominal voltage.'}
    >
      <TextInput
        type="text"
        inputMode="decimal"
        value={text}
        readOnly={readOnly}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          if (t.trim() === '') {
            emitted.current = undefined;
            onChange(undefined);
          } else if (Number.isFinite(Number(t))) {
            emitted.current = Number(t);
            onChange(Number(t));
          }
        }}
      />
    </Field>
  );
}

/**
 * Load icon of a node on the one-line diagram: an ARIA radio group of previews (`Default` clears it).
 * Roving tabindex (checked = 0, others = -1); arrow keys move and select, Home/End jump.
 */
export function IconPicker({
  value,
  disabled,
  onChange,
}: {
  value: HierarchyIcon | undefined;
  disabled: boolean;
  onChange: (icon: HierarchyIcon | undefined) => void;
}) {
  const labelId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const options: { key: HierarchyIcon | ''; label: string }[] = [
    { key: '', label: 'Default' },
    ...HIERARCHY_ICONS.map((i) => ({ key: i, label: ICON_LABEL[i] })),
  ];
  // an unknown stored value matches no option: none is checked and the first stays focusable
  const current = options.findIndex((o) => o.key === (value ?? ''));
  const pick = (i: number) => {
    const o = options[(i + options.length) % options.length]!;
    onChange(o.key === '' ? undefined : o.key);
    refs.current[(i + options.length) % options.length]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0;
    if (step !== 0) pick(i + step);
    else if (e.key === 'Home') pick(0);
    else if (e.key === 'End') pick(options.length - 1);
    else return;
    e.preventDefault();
  };
  return (
    <div className="grid gap-1">
      <span className="text-sm font-medium" id={labelId}>
        Icon
      </span>
      <div role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap gap-1.5">
        {options.map((o, i) => {
          const checked = i === current;
          return (
            <button
              key={o.key}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={o.label}
              title={o.label}
              tabIndex={checked || (current < 0 && i === 0) ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange(o.key === '' ? undefined : o.key)}
              onKeyDown={(e) => onKey(e, i)}
              className={`q-hed-icon${checked ? ' is-checked' : ''}`}
            >
              <LoadIcon icon={o.key === '' ? 'generic' : o.key} size={24} />
              <span className="text-xs">{o.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function DeleteConfirm({
  name,
  count,
  onCancel,
  onConfirm,
}: {
  name: string;
  count: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open title="Delete node" onClose={onCancel}>
      <div className="grid gap-3">
        <p className="m-0 text-sm">
          Delete <b>{name}</b> and the {plural(count, 'node')} inside it? Meters inside it go back
          to Unassigned. Nothing is saved until you press Save.
        </p>
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" onClick={onConfirm}>
            Delete
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
