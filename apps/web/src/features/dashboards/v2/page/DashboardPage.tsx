import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  safeParseDashboardDoc,
  type DashboardDoc,
  type GadgetDoc,
  type GadgetType,
} from '@qtech-ems/contracts';
import { Button, Panel } from '@/design';
import { useAuth } from '@/app/auth';
import { conflictOf, useLibraryItem, useUpdateLibraryItem } from '@/shared/library/useLibrary';
import { GadgetList } from '../../edit/GadgetList';
import { GadgetEditForm } from '../../edit/lazy';
import { addGadget, newGadget, replaceGadget } from '../../edit/docOps';
import { DashboardGrid } from '../frame/DashboardFrame';
import { editDeniedReason, isSystemDocId, privateLine } from './model';
import '../../edit/edit.css';
import './page.css';

const sameDoc = (a: DashboardDoc, b: DashboardDoc) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Dashboards page body. Built-in dashboards render read-only (card Edit is disabled with the reason; copy
 * them from the library menu). Stored dashboards show the Private line and edit in place with `?edit=1`.
 */
export function DashboardPage({ docId, now }: { docId: string; now?: number }) {
  const q = useLibraryItem(docId);
  const { can, status } = useAuth();
  const [params, setParams] = useSearchParams();
  const update = useUpdateLibraryItem();
  const [draft, setDraft] = useState<DashboardDoc | null>(null);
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
  if (wantsEdit && draft === null && doc) setDraft(doc);

  if (q.isError || (item && !doc))
    return (
      <div className="placeholder" role="alert">
        <h1 className="ph-title">Dashboard not found</h1>
        <p className="ph-sub">This dashboard could not be loaded.</p>
      </div>
    );
  if (!doc || !item) return null;

  const leave = () => {
    setDraft(null);
    setForm(null);
    setError(null);
    const next = new URLSearchParams(params);
    next.delete('edit');
    setParams(next, { replace: true });
  };
  const dirty = editing && !sameDoc(draft!, doc);
  const save = () => {
    if (!draft) return;
    setError(null);
    update.mutate(
      { id: item.id, doc: draft, revision: item.revision },
      {
        onSuccess: leave,
        onError: (e) => {
          const c = conflictOf(e);
          setError(
            c
              ? c.currentRevision === null
                ? 'This dashboard was deleted elsewhere.'
                : 'This dashboard was changed elsewhere. Reload it, then edit again.'
              : 'Could not save this dashboard.',
          );
        },
      },
    );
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
          <span className="pl-chip" title="Only visible to you">
            {item.scope === 'shared' ? 'Shared' : 'Private'}
          </span>
          <span>{privateLine(item.name)}</span>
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
                if (!dirty || window.confirm('Discard your unsaved changes?')) leave();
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
              {error}
            </p>
          )}
          <Panel title="Gadgets">
            <GadgetList
              doc={draft!}
              onChange={setDraft}
              onEdit={(g) => setForm({ gadget: g, isNew: false })}
              onAdd={(type: GadgetType) =>
                setForm({ gadget: newGadget(draft!, type), isNew: true })
              }
            />
          </Panel>
        </div>
      )}
      <DashboardGrid
        doc={shown}
        {...(now != null ? { now } : {})}
        {...(cardEdit ? { onEdit: cardEdit } : {})}
        {...(denied ? { editDisabledReason: denied } : {})}
      />
      {form && (
        <GadgetEditForm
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
