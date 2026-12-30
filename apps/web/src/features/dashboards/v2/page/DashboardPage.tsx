import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  safeParseDashboardDoc,
  type DashboardDoc,
  type GadgetDoc,
  type GadgetType,
} from '@qtech-ems/contracts';
import { Button, EmptyState, Panel } from '@/design';
import { lostAnswerText } from '@/shared/api/lostAnswer';
import { useAuth } from '@/app/auth';
import { conflictOf, useLibraryItem, useUpdateLibraryItem } from '@/shared/library/useLibrary';
import { GadgetList } from '../../edit/GadgetList';
import { GadgetEditForm } from '../../edit/lazy';
import { addGadget, newGadget, replaceGadget } from '../../edit/docOps';
import { DashboardGrid, DashboardLoadError } from '../frame/DashboardFrame';
import { KIOSK_RETRY_MS } from '../kiosk/kioskParams';
import { editDeniedReason, isSystemDocId, privateLine } from './model';
import '../../edit/edit.css';
import './page.css';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';
import { DISCARD_TEXT, useLeaveGuard } from './useLeaveGuard';

const sameDoc = (a: DashboardDoc, b: DashboardDoc) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Dashboards page body. Built-in dashboards render read-only (card Edit is disabled with the reason; copy
 * them from the library menu). Stored dashboards show the Private line and edit in place with `?edit=1`.
 */
export function DashboardPage({ docId, now }: { docId: string; now?: number }) {
  const [params, setParams] = useSearchParams();
  // Kiosk (wall screen): nobody can reload, so a failed load is retried on its own.
  const q = useLibraryItem(
    docId,
    params.get('kiosk') === '1' ? { retryErrorMs: KIOSK_RETRY_MS } : {},
  );
  const { can, status } = useAuth();
  const update = useUpdateLibraryItem();
  // The draft keeps the document and revision it started from: Save sends that revision (If-Match), so a
  // refetch while editing can never make a stale draft overwrite someone else's change. A newer revision
  // is taken only when its document is still the one the draft started from (renamed or moved).
  const once = useOneAtATime();
  const [session, setSession] = useState<{
    doc: DashboardDoc;
    base: DashboardDoc;
    revision: number;
  } | null>(null);
  const draft = session?.doc ?? null;
  const setDraft = (d: DashboardDoc) => setSession((s) => (s ? { ...s, doc: d } : s));
  const [conflictRev, setConflictRev] = useState<number | null | undefined>(undefined);
  const [form, setForm] = useState<{ gadget: GadgetDoc; isNew: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const item = q.data ?? null;
  const system = isSystemDocId(docId);
  const doc = useMemo(() => {
    if (!item) return null;
    const r = safeParseDashboardDoc(item.doc);
    return r.success ? r.data : null;
  }, [item]);

  const denied = editDeniedReason(docId, item, {
    canPrivate: can('library.write.private'),
    canShared: can('library.write.shared'),
    unknown: status !== 'authenticated',
  });
  const wantsEdit = params.get('edit') === '1' && !denied && doc !== null;
  const editing = wantsEdit && draft !== null;
  if (wantsEdit && session === null && doc && item)
    setSession({ doc, base: doc, revision: item.revision });
  if (session && doc && item && item.revision > session.revision && sameDoc(doc, session.base))
    setSession({ ...session, revision: item.revision });
  // Out of edit mode by the URL (Back, the same library row): nothing of the last edit stays behind.
  // An unsaved draft gets here only after the leave guard asked.
  if (params.get('edit') !== '1' && (session !== null || form !== null)) {
    setSession(null);
    setForm(null);
    setError(null);
    setConflictRev(undefined);
  }
  const unsaved = session !== null && !sameDoc(session.doc, session.base);
  const release = useLeaveGuard(unsaved, docId);

  if (q.isError || (item && !doc)) return <DashboardLoadError error={q.error} />;
  if (!doc || !item) return null;

  const leave = () => {
    release();
    setSession(null);
    setForm(null);
    setError(null);
    setConflictRev(undefined);
    const next = new URLSearchParams(params);
    next.delete('edit');
    setParams(next, { replace: true });
  };
  const dirty = editing && unsaved;
  const save = () => {
    if (!session) return;
    setError(null);
    setConflictRev(undefined);
    const send = { id: item.id, doc: session.doc, revision: session.revision };
    void once(
      () =>
        new Promise<void>((done) =>
          update.mutate(send, {
            onSuccess: () => {
              done();
              leave();
            },
            onError: (e) => {
              done();
              const c = conflictOf(e);
              if (c) setConflictRev(c.currentRevision);
              setError(
                c
                  ? c.currentRevision === null
                    ? 'This dashboard was deleted elsewhere.'
                    : 'This dashboard was changed elsewhere. Reload it, then edit again.'
                  : (lostAnswerText(e) ?? 'Could not save this dashboard.'),
              );
            },
          }),
        ),
    );
  };
  // Conflict: load the current version. With the same document the draft stays and only the revision
  // moves up; otherwise keep editing from the current version (the stale draft is dropped).
  const reload = async () => {
    const r = await q.refetch();
    const parsed = r.data ? safeParseDashboardDoc(r.data.doc) : null;
    if (!r.data || !parsed?.success) {
      // Keep the stale revision: adopting the new one without its document would let Save overwrite it.
      setError(
        r.data
          ? 'The current version of this dashboard could not be read, so it cannot be edited here.'
          : 'Could not reload this dashboard.',
      );
      return;
    }
    const { revision } = r.data;
    setSession((s) =>
      s && sameDoc(parsed.data, s.base)
        ? { ...s, revision: Math.max(s.revision, revision) }
        : { doc: parsed.data, base: parsed.data, revision },
    );
    setError(null);
    setConflictRev(undefined);
  };
  const startEdit = () => {
    const next = new URLSearchParams(params);
    next.set('edit', '1');
    setParams(next, { replace: true });
  };
  const shown = editing ? draft! : doc;
  // A built-in card shows Edit disabled with the reason; a stored one opens the edit mode.
  const cardEdit = editing ? undefined : () => startEdit();

  return (
    <>
      {!system && (
        <div className="pl-private">
          <span
            className="pl-chip"
            title={
              item.scope === 'shared' ? 'Visible to everyone on this site' : 'Only visible to you'
            }
          >
            {item.scope === 'shared' ? 'Shared' : 'Private'}
          </span>
          <span>{privateLine(item.name, item.scope === 'shared')}</span>
        </div>
      )}
      {editing && (
        <div className="d5-edit">
          <div className="ed-bar" role="toolbar" aria-label="Dashboard actions">
            <Button variant="primary" onClick={save} disabled={!dirty || update.isPending}>
              Save
            </Button>
            <Button
              onClick={() => {
                if (!dirty || window.confirm(DISCARD_TEXT)) leave();
              }}
            >
              Cancel editing
            </Button>
          </div>
          <p className="ed-banner" role="status">
            {dirty ? 'You have unsaved changes.' : 'Editing. Change gadgets below, then Save.'}
          </p>
          {error && (
            <p role="alert" className="q-err">
              {error}{' '}
              {typeof conflictRev === 'number' && (
                <Button size="sm" onClick={() => void reload()}>
                  Reload
                </Button>
              )}
            </p>
          )}
          <Panel title="Gadgets">
            <GadgetList
              ui="v2"
              doc={draft!}
              onChange={setDraft}
              onEdit={(g) => setForm({ gadget: g, isNew: false })}
              onAdd={(type: GadgetType) =>
                setForm({ gadget: newGadget(draft!, type, 'v2'), isNew: true })
              }
            />
          </Panel>
        </div>
      )}
      {!system && !editing && shown.gadgets.length === 0 ? (
        <>
          <h1 className="sr-only">{shown.name}</h1>
          <EmptyState
            as="h2"
            title="No gadgets yet"
            action={
              !denied && params.get('kiosk') !== '1' ? (
                <Button variant="primary" onClick={startEdit}>
                  Add gadgets
                </Button>
              ) : undefined
            }
          />
        </>
      ) : (
        <DashboardGrid
          doc={shown}
          {...(now != null ? { now } : {})}
          {...(cardEdit ? { onEdit: cardEdit } : {})}
          {...(denied ? { editDisabledReason: denied } : {})}
        />
      )}
      {form && (
        <GadgetEditForm
          ui="v2"
          cols={draft?.layout?.cols ?? 3}
          siblings={draft?.gadgets ?? []}
          open
          gadget={form.gadget}
          title={form.isNew ? 'Add gadget' : 'Edit gadget'}
          onCancel={() => setForm(null)}
          onSave={(g) => {
            if (!draft) return;
            setDraft(form.isNew ? addGadget(draft, g) : replaceGadget(draft, g));
            setForm(null);
          }}
        />
      )}
    </>
  );
}
