import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ReportRunDto } from '@qtech-ems/contracts';
import { reportsApi } from './api';
import {
  FORMAT_SHORT,
  POLL_EVERY_MS,
  POLL_MAX_MS,
  fileErrorText,
  saveBlob,
  sizeText,
} from './reportFiles';
import { REPORT_RUNS_KEY, useReportTemplates } from './useReportDownload';
import { templateById } from './templates';
import { dateTimeText } from './view';
import './reports-v2.css';

const STATUS_TEXT: Record<ReportRunDto['status'], string> = {
  queued: 'Waiting',
  running: 'Preparing',
  done: 'Ready',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/**
 * Recent files: the report files the user asked for, newest first (an engineer or admin sees everyone's). It is
 * shown only when there is at least one run, so a user who never asked for a file sees the page as before.
 */
export function RecentFiles() {
  // Polling for unfinished files stops 90 s after the card was shown, like the poll of one download.
  const [mountedAt] = useState(() => Date.now());
  const runs = useQuery({
    queryKey: REPORT_RUNS_KEY,
    queryFn: ({ signal }) => reportsApi.runs(50, signal),
    // A file that is still being made refreshes itself.
    refetchInterval: (q) =>
      Array.isArray(q.state.data) &&
      q.state.data.some((r) => r.status === 'queued' || r.status === 'running') &&
      Date.now() - mountedAt < POLL_MAX_MS
        ? POLL_EVERY_MS
        : false,
    retry: false,
  });
  const days = useReportTemplates().data?.[0]?.retentionDays;
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const rows = Array.isArray(runs.data) ? runs.data : [];
  if (runs.isError && rows.length === 0)
    return (
      <section className="rep-files" aria-label="Recent files">
        <div className="rep-error" role="alert">
          Recent files could not be loaded.{' '}
          <button type="button" className="btn-ghost" onClick={() => void runs.refetch()}>
            Try again
          </button>
        </div>
      </section>
    );
  if (rows.length === 0) return null;
  const mark = (id: string, on: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const get = async (r: ReportRunDto) => {
    mark(r.id, true);
    setMessage(null);
    try {
      saveBlob(r.fileName ?? `report.${r.format}`, await reportsApi.file(r.id));
    } catch (e) {
      setMessage(fileErrorText(e));
    } finally {
      mark(r.id, false);
    }
  };

  return (
    <section className="rep-files" aria-labelledby="rep-files-h">
      <h2 id="rep-files-h">Recent files</h2>
      <div className="rep-tblwrap" tabIndex={0} role="group" aria-label="Recent files, scrollable">
        <table className="rep-tbl rep-list" role="table" aria-label="Recent files">
          <thead role="rowgroup">
            <tr role="row">
              {[
                'Name',
                'Format',
                'Status',
                'Requested by',
                'Requested at (PKT)',
                'Size',
                'Download',
              ].map((h) => (
                <th key={h} scope="col" role="columnheader">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {rows.map((r) => (
              <tr key={r.id} role="row">
                <td role="cell" data-label="Name">
                  <b>{r.fileName ?? templateById(r.template)?.title ?? r.template}</b>
                </td>
                <td role="cell" data-label="Format">
                  {FORMAT_SHORT[r.format]}
                </td>
                <td role="cell" data-label="Status" className={`rep-st rep-st-${r.status}`}>
                  <span>
                    {STATUS_TEXT[r.status]}
                    {r.status === 'failed' && r.error ? `: ${r.error}` : ''}
                  </span>
                </td>
                <td role="cell" data-label="Requested by">
                  {r.requestedByName ?? '—'}
                </td>
                <td role="cell" data-label="Requested at (PKT)">
                  {dateTimeText(Date.parse(r.requestedAt))}
                </td>
                <td role="cell" data-label="Size">
                  {r.status === 'done' ? sizeText(r.fileSize) : '—'}
                </td>
                <td role="cell" data-label="Download">
                  {r.status === 'done' ? (
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={busy.has(r.id)}
                      aria-label={`Download ${r.fileName ?? 'file'}`}
                      onClick={() => void get(r)}
                    >
                      Download
                    </button>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {message && (
        <div className="rep-error" role="alert">
          {message}
        </div>
      )}
      {days !== undefined && <p className="rep-hint">Files are kept for {days} days.</p>}
    </section>
  );
}
