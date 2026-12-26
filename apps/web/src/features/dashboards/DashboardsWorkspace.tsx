import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';
import {
  safeParseDashboardDoc,
  type DashboardDoc,
  type GadgetDoc,
  type GadgetType,
  type LibraryItem,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { PanelLeft } from 'lucide-react';
import { Button, EmptyState, Panel, Skeleton } from '@/design';
import { useAuth } from '@/app/auth';
import {
  LibraryPanel,
  conflictOf,
  useCreateLibraryItem,
  useDeleteLibraryItem,
  useLibrary,
  useLibraryItem,
  useRenameLibraryItem,
  useUpdateLibraryItem,
  type LibraryEntry,
} from '@/shared/library';
import { lostAnswerText } from '@/shared/api/lostAnswer';
import { GadgetDetail } from './detail/lazy';
import { DashboardRenderer } from './DashboardRenderer';
import { GadgetDetailHost, GadgetPeriodHost } from './gadgets/Gadget';
import { GadgetList } from './edit/GadgetList';
import type { ConflictAction, SaveAsValues } from './edit/dialogs';
import {
  ConfirmDeleteDialog,
  ConflictDialog,
  GadgetEditForm,
  RenameDialog,
  SaveAsDialog,
} from './edit/lazy';
import { addGadget, blankDashboard, newGadget, replaceGadget } from './edit/docOps';
import './dashboards.css';
import './edit/edit.css';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

/** A read-only dashboard that ships in code (e.g. Plant Summary). Users copy it with Save as. */
export interface SystemDashboard {
  id: string;
  name: string;
  /** The document to draw; null while `loading` or `error` explains why there is none. */
  doc: DashboardDoc | null;
  loading?: boolean;
  /** Shown instead of the dashboard (e.g. a failed request with a retry button). */
  error?: ReactNode;
  /** Shown above the dashboard (e.g. "set up the hierarchy first"). */
  notice?: ReactNode;
}

const NEW_ID = '__new__';
const SYSTEM_READONLY = 'System dashboards are read-only. Use Save as… to make your own copy.';

interface Conflict {
  action: ConflictAction;
  currentRevision: number | null;
  /** Repeat the action against the given revision (overwrite). */
  retry: (revision: number) => void;
}

/**
 * Period choices made on a card that were not saved into a dashboard (System dashboards, or a role that
 * cannot edit): they last for the browser session. Keyed by dashboard and gadget id.
 */
const sessionPeriods = new Map<string, PeriodPreset>();
export const clearSessionPeriods = () => sessionPeriods.clear();

const withPeriod = (doc: DashboardDoc, gadgetId: string, period: PeriodPreset): DashboardDoc => ({
  ...doc,
  gadgets: doc.gadgets.map((g) => (g.id === gadgetId ? { ...g, period } : g)),
});

const sameDoc = (a: DashboardDoc | null, b: DashboardDoc | null) =>
  JSON.stringify(a) === JSON.stringify(b);

/** For a failed write. */
const messageOf = (err: unknown) =>
  lostAnswerText(err) ?? (err instanceof Error ? err.message : 'Something went wrong');

/**
 * Library persistence UI for dashboards: pick a dashboard from System / Shared / My, edit it (gadget
 * form, add, remove, reorder), Save, Save as…, Rename and Delete. Page layout belongs to the Dashboards
 * activity; mount this component where the saved dashboards should appear.
 */
export function DashboardsWorkspace({
  systemDashboards = [],
  siteId,
  initialSelectedId = null,
}: {
  systemDashboards?: readonly SystemDashboard[];
  siteId?: string;
  initialSelectedId?: string | null;
}) {
  const { can, status } = useAuth();
  const ready = status === 'authenticated';
  const canPrivate = can('library.write.private');
  const canShared = can('library.write.shared');

  const lib = useLibrary('dashboard', siteId);
  // A gadget's detail is a route: /dashboards/:dashboardId/gadgets/:gadgetId (linkable; Back closes it).
  const location = useLocation();
  const navigate = useNavigate();
  const route = matchPath('/dashboards/:dashId/gadgets/:gid', location.pathname);
  const routeDash = route?.params.dashId ?? null;
  const routeGadget = route?.params.gid ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedId ?? routeDash ?? systemDashboards[0]?.id ?? null,
  );
  useEffect(() => {
    if (routeDash && routeDash !== selectedId) setSelectedId(routeDash);
    // only a change of the URL moves the selection; the user's own picks do not touch the route
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeDash]);
  const [draft, setDraft] = useState<DashboardDoc | null>(null);
  const [gadgetForm, setGadgetForm] = useState<{ gadget: GadgetDoc; isNew: boolean } | null>(null);
  const [dialog, setDialog] = useState<'saveAs' | 'rename' | 'delete' | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [libOpen, setLibOpen] = useState(false);

  const home = systemDashboards[0]?.id ?? null;
  const system = systemDashboards.find((s) => s.id === selectedId);
  const isNew = selectedId === NEW_ID;
  const stored = selectedId !== null && !system && !isNew ? selectedId : null;
  const itemQ = useLibraryItem(stored);
  const item: LibraryItem | null = stored && itemQ.data?.id === stored ? itemQ.data : null;

  const create = useCreateLibraryItem();
  const once = useOneAtATime();
  const update = useUpdateLibraryItem();
  const rename = useRenameLibraryItem();
  const del = useDeleteLibraryItem();
  const busy = create.isPending || update.isPending || rename.isPending || del.isPending;

  const parsed = useMemo(() => (item ? safeParseDashboardDoc(item.doc) : null), [item]);
  const baseDoc: DashboardDoc | null = system
    ? system.doc
    : isNew
      ? blankDashboard()
      : parsed?.success
        ? parsed.data
        : null;
  const editing = draft !== null;
  const [sessionTick, setSessionTick] = useState(0);
  // session choices sit on top of the stored document while it is only being viewed
  const viewDoc = useMemo(() => {
    if (!baseDoc || selectedId === null) return baseDoc;
    return baseDoc.gadgets.reduce((doc, g) => {
      const p = sessionPeriods.get(`${selectedId}|${g.id}`);
      return p && p !== g.period ? withPeriod(doc, g.id, p) : doc;
    }, baseDoc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseDoc, selectedId, sessionPeriods.size, sessionTick]);
  const shown = draft ?? viewDoc;
  const dirty = editing && !sameDoc(draft, isNew ? blankDashboard() : baseDoc);
  const title = item?.name ?? system?.name ?? (isNew ? 'New dashboard' : '');

  const openDetail = useCallback(
    (gadgetId: string) =>
      navigate(
        `/dashboards/${encodeURIComponent(selectedId ?? '')}/gadgets/${encodeURIComponent(gadgetId)}`,
        { state: { gadgetDetail: true } },
      ),
    [navigate, selectedId],
  );
  const closeDetail = useCallback(() => {
    if ((location.state as { gadgetDetail?: boolean } | null)?.gadgetDetail) navigate(-1);
    else navigate('/dashboards', { replace: true });
  }, [navigate, location.state]);
  const detailGadget =
    routeGadget && routeDash === selectedId
      ? (shown?.gadgets.find((g) => g.id === routeGadget) ?? null)
      : null;
  const settled = shown !== null && routeDash === selectedId;
  useEffect(() => {
    // a stale link (the gadget was removed or never existed) falls back to the dashboard
    if (routeGadget && settled && !detailGadget) navigate('/dashboards', { replace: true });
  }, [routeGadget, settled, detailGadget, navigate]);

  const entries = useMemo(
    () => ({
      system: systemDashboards.map((s): LibraryEntry => ({
        id: s.id,
        name: s.name,
        kind: 'dashboard',
      })),
      shared: lib.entries.shared,
      mine: lib.entries.mine,
    }),
    [systemDashboards, lib.entries],
  );

  const editDenied: string | undefined = system
    ? SYSTEM_READONLY
    : !ready
      ? undefined
      : item?.scope === 'shared' && !canShared
        ? 'Only engineers and admins can change shared dashboards.'
        : !canPrivate
          ? 'Your role cannot edit dashboards.'
          : undefined;
  // Until /auth/me answers nothing is denied; the API enforces the role either way.
  const saveAsDenied = !ready || canPrivate ? undefined : 'Your role cannot save dashboards.';

  const setPeriod = useCallback(
    (gadgetId: string, preset: PeriodPreset) => {
      if (selectedId === null) return;
      if (draft) {
        setDraft(withPeriod(draft, gadgetId, preset));
        return;
      }
      const key = `${selectedId}|${gadgetId}`;
      const remember = () => {
        sessionPeriods.set(key, preset);
        setSessionTick((t) => t + 1);
      };
      remember();
      // My and Shared dashboards keep the choice in the saved document, when the role may edit it
      if (item && baseDoc && !isNew && !editDenied) {
        update.mutate(
          { id: item.id, doc: withPeriod(baseDoc, gadgetId, preset), revision: item.revision },
          {
            onSuccess: () => {
              sessionPeriods.delete(key);
              setSessionTick((t) => t + 1);
            },
            // a conflict or a refusal leaves the choice for this session instead of losing it
          },
        );
      }
    },
    [selectedId, draft, item, baseDoc, isNew, update, editDenied],
  );

  const periodHost = useMemo(() => ({ setPeriod }), [setPeriod]);

  const leave = (): boolean => !dirty || window.confirm('Discard your unsaved changes?');
  const select = (id: string | null) => {
    if (!leave()) return;
    setSelectedId(id);
    setDraft(null);
    setError(null);
    setLibOpen(false);
  };

  const fail = (err: unknown, action: ConflictAction, retry: (rev: number) => void) => {
    const c = conflictOf(err);
    if (c) setConflict({ action, currentRevision: c.currentRevision, retry });
    else setError(messageOf(err));
  };

  const doSave = (revision: number) => {
    if (!item || !draft) return;
    setError(null);
    const send = { id: item.id, doc: draft, revision };
    void once(
      () =>
        new Promise<void>((done) =>
          update.mutate(send, {
            onSuccess: () => {
              done();
              setDraft(null);
              setConflict(null);
            },
            onError: (e) => {
              done();
              fail(e, 'save', doSave);
            },
          }),
        ),
      'save',
    );
  };

  const doSaveAs = (v: SaveAsValues) => {
    if (!shown) return;
    setError(null);
    const doc: DashboardDoc = {
      ...shown,
      name: v.name,
      id: shown.id === 'new' ? crypto.randomUUID() : shown.id,
    };
    void once(() =>
      create
        .mutateAsync({
          kind: 'dashboard',
          scope: v.scope,
          siteId,
          name: v.name,
          folder: v.folder,
          doc,
        })
        .then(
          (created) => {
            setSelectedId(created.id);
            setDraft(null);
            setDialog(null);
            setConflict(null);
          },
          (e) => setError(messageOf(e)),
        ),
    );
  };

  const doRename = (change: { name: string; folder: string }) => (revision: number) => {
    if (!item) return;
    setError(null);
    rename.mutate(
      { id: item.id, change, revision },
      {
        onSuccess: () => {
          setDialog(null);
          setConflict(null);
        },
        onError: (e) => {
          setDialog(null);
          fail(e, 'rename', doRename(change));
        },
      },
    );
  };

  const doDelete = (revision: number | undefined) => {
    if (!item) return;
    setError(null);
    del.mutate(
      { id: item.id, revision },
      {
        onSuccess: () => {
          setSelectedId(home);
          setDraft(null);
          setDialog(null);
          setConflict(null);
        },
        onError: (e) => {
          setDialog(null);
          fail(e, 'delete', (rev) => doDelete(rev));
        },
      },
    );
  };

  const reload = () => {
    const wasSave = conflict?.action === 'save';
    setConflict(null);
    if (wasSave) setDraft(null);
    void itemQ.refetch();
  };

  const applyGadget = (g: GadgetDoc) => {
    if (!draft || !gadgetForm) return;
    setDraft(gadgetForm.isNew ? addGadget(draft, g) : replaceGadget(draft, g));
    setGadgetForm(null);
  };

  const startNew = () => {
    if (!leave()) return;
    setSelectedId(NEW_ID);
    setDraft(blankDashboard());
    setError(null);
  };

  const body = () => {
    if (selectedId === null) {
      return (
        <EmptyState
          title="Pick a dashboard"
          description="Choose one from the library, or create a new dashboard."
        />
      );
    }
    if (stored && itemQ.isError) {
      return (
        <EmptyState
          title="Could not open this dashboard"
          description="It may have been deleted by someone else."
        />
      );
    }
    if (stored && !item) return <Skeleton height={160} />;
    if (system?.error) return <div role="alert">{system.error}</div>;
    if (system?.loading) {
      return (
        <div role="status" aria-label="Loading dashboard" className="dash-loading">
          <Skeleton height={120} />
          <Skeleton height={120} />
        </div>
      );
    }
    if (!shown) {
      return (
        <EmptyState
          title="This dashboard cannot be shown"
          description="Its saved document is not a valid dashboard."
        />
      );
    }
    return (
      <>
        {system?.notice}
        {editing && (
          <Panel title="Gadgets">
            <GadgetList
              doc={draft}
              onChange={setDraft}
              onEdit={(g) => setGadgetForm({ gadget: g, isNew: false })}
              onAdd={(type: GadgetType) =>
                setGadgetForm({ gadget: newGadget(draft, type), isNew: true })
              }
            />
          </Panel>
        )}
        {shown.gadgets.length > 0 && (
          <GadgetPeriodHost.Provider value={periodHost}>
            <GadgetDetailHost.Provider value={isNew ? null : { open: openDetail }}>
              <DashboardRenderer doc={{ ...shown, name: title }} />
              {detailGadget && (
                <GadgetDetail key={detailGadget.id} gadget={detailGadget} onClose={closeDetail} />
              )}
            </GadgetDetailHost.Provider>
          </GadgetPeriodHost.Provider>
        )}
      </>
    );
  };

  const sub = system
    ? 'System dashboard · read-only'
    : item
      ? item.scope === 'shared'
        ? `Shared dashboard${item.ownerName ? ` · by ${item.ownerName}` : ''}`
        : 'My dashboard'
      : isNew
        ? 'Not saved yet'
        : '';

  return (
    <div className="dash">
      <aside
        className="dash-lib"
        data-open={libOpen ? 'true' : 'false'}
        aria-label="Dashboard library"
      >
        <LibraryPanel
          title="Dashboards"
          system={systemDashboards.length > 0 ? entries.system : undefined}
          shared={entries.shared}
          mine={entries.mine}
          selectedId={selectedId}
          onSelect={(e) => select(e.id)}
          onAdd={startNew}
          addDisabledReason={saveAsDenied}
          addLabel="New dashboard"
        />
      </aside>
      <div className="dash-main">
        <div className="dash-head">
          <h1>{title || 'Dashboards'}</h1>
          <span className="dash-sub">{sub}</span>
          <button
            type="button"
            className="q-btn sm dash-lib-toggle"
            aria-expanded={libOpen}
            onClick={() => setLibOpen((o) => !o)}
          >
            <PanelLeft size={14} aria-hidden="true" /> Library
          </button>
        </div>
        {selectedId !== null && (
          <div className="ed-bar" role="toolbar" aria-label="Dashboard actions">
            {!editing && (system || item) && (
              <Button
                variant="primary"
                onClick={() => setDraft(viewDoc)}
                disabledReason={editDenied}
                disabled={!baseDoc}
              >
                Edit
              </Button>
            )}
            {!editing && (system || item) && editDenied && (
              <span className="ed-why" role="note">
                {editDenied}
              </span>
            )}
            {editing && !isNew && item && (
              <Button
                variant="primary"
                onClick={() => doSave(item.revision)}
                disabled={busy || !dirty}
              >
                Save
              </Button>
            )}
            {(system || item || editing) && (
              <Button
                variant={isNew ? 'primary' : 'default'}
                onClick={() => setDialog('saveAs')}
                disabledReason={saveAsDenied}
                disabled={!shown}
              >
                Save as…
              </Button>
            )}
            {item && !editing && (
              <Button onClick={() => setDialog('rename')} disabledReason={editDenied}>
                Rename
              </Button>
            )}
            {item && !editing && (
              <Button onClick={() => setDialog('delete')} disabledReason={editDenied}>
                Delete
              </Button>
            )}
            {editing && (
              <Button
                onClick={() => {
                  if (!leave()) return;
                  setDraft(null);
                  if (isNew) setSelectedId(home);
                }}
              >
                {isNew ? 'Discard' : 'Cancel editing'}
              </Button>
            )}
          </div>
        )}
        {editing && (
          <p className="ed-banner" role="status">
            {isNew
              ? 'New dashboard (not saved yet). Add gadgets, then use Save as….'
              : dirty
                ? 'You have unsaved changes.'
                : 'Editing. Change gadgets below, then Save.'}
          </p>
        )}
        {error && (
          <p role="alert" className="q-err">
            {error}
          </p>
        )}
        {body()}
      </div>

      {gadgetForm && (
        <GadgetEditForm
          open
          gadget={gadgetForm.gadget}
          title={gadgetForm.isNew ? 'Add gadget' : 'Edit gadget'}
          onCancel={() => setGadgetForm(null)}
          onSave={applyGadget}
        />
      )}
      <SaveAsDialog
        open={dialog === 'saveAs'}
        initialName={isNew ? '' : `${title} copy`}
        canShared={canShared}
        busy={create.isPending}
        error={dialog === 'saveAs' ? error : null}
        onCancel={() => {
          setDialog(null);
          setError(null);
        }}
        onSave={doSaveAs}
      />
      <RenameDialog
        open={dialog === 'rename' && item !== null}
        name={item?.name ?? ''}
        folder={item?.folder ?? ''}
        busy={rename.isPending}
        onCancel={() => setDialog(null)}
        onSave={(v) => item && doRename(v)(item.revision)}
      />
      <ConfirmDeleteDialog
        open={dialog === 'delete'}
        name={title}
        busy={del.isPending}
        onCancel={() => setDialog(null)}
        onConfirm={() => item && doDelete(item.revision)}
      />
      <ConflictDialog
        action={conflict?.action ?? null}
        currentRevision={conflict?.currentRevision ?? null}
        busy={busy}
        onReload={reload}
        onOverwrite={() =>
          conflict?.currentRevision != null && conflict.retry(conflict.currentRevision)
        }
        onSaveAsNew={() => {
          setConflict(null);
          setDialog('saveAs');
        }}
        onCancel={() => setConflict(null)}
      />
    </div>
  );
}
