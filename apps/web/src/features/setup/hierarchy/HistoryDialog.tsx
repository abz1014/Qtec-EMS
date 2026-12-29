import type { HierarchyDoc, HierarchyRevisionDetail } from '@qtech-ems/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Dialog, Pill } from '@/design';
import { errorText, savedByYou } from '@/features/account/errors';
import { fmtWhen } from '@/features/account/AccountPage';
import { ApiError, api } from '@/shared/api/client';
import { childrenOf, fromDocNodes, type EditNode } from './tree';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

function ReadOnlyTree({ nodes }: { nodes: EditNode[] }) {
  const render = (parentId: string | null, depth: number): React.ReactNode =>
    childrenOf(nodes, parentId).map((n) => (
      <li key={n.id}>
        <div className="q-hed-row" style={{ paddingInlineStart: 8 + depth * 18 }}>
          <span className="q-hed-kind">{n.kind}</span>
          <span className="q-hed-name">{n.name}</span>
          {n.deviceId && <span className="q-hed-sub">{n.deviceId}</span>}
          {n.isTotal && <Pill tone="info">Total</Pill>}
        </div>
        <ul>{render(n.id, depth + 1)}</ul>
      </li>
    ));
  return (
    <ul className="q-hed-tree" aria-label="Revision contents">
      {render(null, 0)}
    </ul>
  );
}

const RESTORE_CONFLICT =
  'Someone else changed this hierarchy, so nothing was restored. Reload the page to see the latest version, then try again.';

/** Revision list with a read-only view and restore (saves the old document as a new revision). */
export function HistoryDialog({
  siteId,
  currentRevision,
  restoreReason,
  dirty,
  onRestore,
  onClose,
}: {
  siteId: string;
  currentRevision: number;
  restoreReason: string | null;
  dirty: boolean;
  /** PUTs the document with the current revision; resolves when saved. */
  onRestore: (doc: HierarchyDoc) => Promise<void>;
  onClose: () => void;
}) {
  const list = useQuery({
    queryKey: ['hierarchy-revisions', siteId, currentRevision],
    queryFn: ({ signal }) => api.hierarchyRevisions(siteId, 50, signal),
  });
  const [viewing, setViewing] = useState<HierarchyRevisionDetail | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const view = useMutation({
    mutationFn: (rev: number) => api.hierarchyRevision(rev, siteId),
    onSuccess: setViewing,
    onError: (e) => setErr(errorText(e)),
  });
  const once = useOneAtATime();
  const restore = useMutation({
    mutationFn: async (rev: number) => {
      const d = await api.hierarchyRevision(rev, siteId);
      await onRestore(d.doc);
    },
    onSuccess: onClose,
    onError: (e) => {
      setConfirm(null);
      if (e instanceof ApiError && e.status === 409 && !savedByYou(e)) {
        // the API's own sentence is about If-Match; show the newer entry in the list behind it
        setErr(RESTORE_CONFLICT);
        void list.refetch();
      } else setErr(errorText(e));
    },
  });

  return (
    <Dialog open title="Revision history" onClose={onClose}>
      <div className="grid gap-3">
        {err && (
          <p role="alert" className="m-0 text-sm text-bad-text">
            {err}
          </p>
        )}
        {viewing ? (
          <>
            <p className="m-0 text-sm">
              Revision {viewing.revision}, saved by {viewing.createdBy} on{' '}
              {fmtWhen(viewing.createdAt)}.
            </p>
            <ReadOnlyTree nodes={fromDocNodes(viewing.doc.nodes)} />
            <div className="flex justify-end gap-2">
              <Button onClick={() => setViewing(null)}>Back to list</Button>
            </div>
          </>
        ) : (
          <>
            {list.isLoading && <p className="m-0 text-sm text-muted">Loading history...</p>}
            {list.isError && (
              <p role="alert" className="m-0 text-sm text-bad-text">
                Could not load the history.
              </p>
            )}
            {list.data?.length === 0 && (
              <p className="m-0 text-sm text-muted">Nothing has been saved yet.</p>
            )}
            <ul className="m-0 grid list-none gap-1 p-0">
              {list.data?.map((r) => (
                <li key={r.revision} className="q-hed-device">
                  <span className="n text-sm">
                    <b>Revision {r.revision}</b>
                    {r.revision === currentRevision && <> (current)</>}
                    <span className="q-hed-sub block">
                      {r.createdBy}, {fmtWhen(r.createdAt)}
                    </span>
                  </span>
                  <span className="flex gap-1.5">
                    <Button
                      size="sm"
                      aria-label={`View revision ${r.revision}`}
                      onClick={() => view.mutate(r.revision)}
                    >
                      View
                    </Button>
                    {r.revision !== currentRevision &&
                      (confirm === r.revision ? (
                        <Button
                          size="sm"
                          variant="primary"
                          aria-label={`Confirm restore of revision ${r.revision}`}
                          disabled={restore.isPending}
                          onClick={() =>
                            void once(() => restore.mutateAsync(r.revision).catch(() => undefined))
                          }
                        >
                          Confirm restore
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          aria-label={`Restore revision ${r.revision}`}
                          disabledReason={restoreReason ?? undefined}
                          onClick={() => setConfirm(r.revision)}
                        >
                          Restore
                        </Button>
                      ))}
                  </span>
                </li>
              ))}
            </ul>
            {confirm !== null && (
              <p className="m-0 text-sm">
                Restoring saves revision {confirm} as a new revision.
                {dirty && ' Your unsaved edits will be discarded.'}
              </p>
            )}
            <div className="flex justify-end">
              <Button onClick={onClose}>Close</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
