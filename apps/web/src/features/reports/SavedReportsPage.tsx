import { Link, useParams } from 'react-router-dom';
import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { Button, EmptyState, Panel, Skeleton } from '@/design';
import { useAuth } from '@/app/auth';
import { stamp } from './energy-usage/model';
import { ReportView } from './energy-usage/ReportView';
import { parseRunDoc } from './v2/savedRuns';
import { useDeleteLibraryItem, useLibrary, useLibraryItem } from '@/shared/library/useLibrary';
import { useActiveSite } from '@/shared/site';

function Row({ item }: { item: LibraryItemSummary }) {
  const del = useDeleteLibraryItem();
  const { can } = useAuth();
  const when = item.createdAt ? stamp(item.createdAt) : '';
  return (
    <tr>
      <th scope="row">
        <Link to={`/saved-reports/${item.id}`} className="underline">
          {item.name}
        </Link>
      </th>
      <td>{item.folder || 'Energy usage'}</td>
      <td>{when}</td>
      <td>{item.ownerName ?? ''}</td>
      <td className="r">
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Delete ${item.name}`}
          disabled={del.isPending}
          disabledReason={
            can('library.write.private') ? undefined : 'Your role cannot delete reports'
          }
          onClick={() => del.mutate({ id: item.id })}
        >
          Delete
        </Button>
      </td>
    </tr>
  );
}

/** Generated runs, newest first. Private runs are the user's own; shared runs show for everyone. */
export function SavedReportsPage() {
  const { siteId } = useActiveSite();
  const lib = useLibrary('report', siteId);
  const items = [...(lib.data?.mine ?? []), ...(lib.data?.shared ?? [])].sort((a, b) =>
    (b.createdAt ?? '').localeCompare(a.createdAt ?? ''),
  );
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight">Saved Reports</h1>
      <Panel>
        {lib.isPending ? (
          <Skeleton height={96} />
        ) : lib.isError ? (
          <EmptyState
            as="h2"
            title="Saved reports could not be loaded"
            description="Try again in a moment."
          />
        ) : items.length === 0 ? (
          <EmptyState
            as="h2"
            title="No saved reports yet"
            description="Reports are kept here when you press Save, so you can open them again."
            action={
              <Link to="/reports" className="mt-3 inline-block underline">
                Go to Reports
              </Link>
            }
          />
        ) : (
          <div className="q-rpt-scroll">
            <table className="q-rpt-table" aria-label="Saved reports">
              <thead>
                <tr>
                  <th scope="col">Report</th>
                  <th scope="col">Template</th>
                  <th scope="col">Generated</th>
                  <th scope="col">By</th>
                  <th scope="col" className="r">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <Row key={i.id} item={i} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

/** One stored run, opened exactly as generated. */
export function SavedReportPage() {
  const { id = '' } = useParams();
  const q = useLibraryItem(id);
  const run = q.data ? parseRunDoc(q.data.doc) : null;
  return (
    <div className="space-y-5">
      <div className="q-noprint">
        <p className="text-xs text-muted">
          <Link to="/saved-reports" className="underline">
            Saved Reports
          </Link>
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">{q.data?.name ?? 'Saved report'}</h1>
      </div>
      {q.isPending ? (
        <Skeleton height={256} />
      ) : !run ? (
        <Panel>
          <EmptyState
            as="h2"
            title="This report could not be opened"
            description="It may have been deleted, or it was saved by a newer version."
          />
        </Panel>
      ) : run.kind !== 'energy' ? (
        <Panel>
          <EmptyState
            as="h2"
            title="Open this report in the new look"
            description="This page cannot show this kind of report."
            action={
              <Link to={`/saved-reports/${id}?ui=v2`} className="mt-3 inline-block underline">
                Open this report in the new look
              </Link>
            }
          />
        </Panel>
      ) : (
        <Panel>
          <ReportView doc={run.doc} />
        </Panel>
      )}
    </div>
  );
}
