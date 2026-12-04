import { useMemo } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { parseV2Route } from '@/app/shell/librarySpec';
import { GadgetCard, PreviewBadge } from '@/design/gadget';
import { downloadCsv, toCsv } from '@/features/dashboards/gadgets/csv';
import { reportCsv, reportFileName } from '@/features/reports/energy-usage/model';
import { downloadText } from '@/features/reports/energy-usage/ReportView';
import { api } from '@/shared/api/client';
import { useHierarchy } from '@/shared/hierarchy';
import { libraryItemKey, useLibrary, useLibraryItem } from '@/shared/library/useLibrary';
import { useActiveSite } from '@/shared/site';
import { ReportDocument } from './ReportDocument';
import { rangeText } from './periods';
import { memoryRun, parseRunDoc, useMemoryRuns, type RunDoc } from './savedRuns';
import { sampleView } from './sample';
import { templateById } from './templates';
import { useStoredRunCost } from './useEnergyReport';
import { csvRows, dateTimeText, energyView, rollupText, type ReportMeta } from './view';
import './reports-v2.css';

interface Row {
  id: string;
  name: string;
  by: string;
  createdAt: string | null;
  /** List order: newest saved first. */
  savedAt: string | null;
  summary?: LibraryItemSummary;
  doc?: unknown;
}

const iso = (s: string | null) => (s ? Date.parse(s) : NaN);

/** Stored runs (newest first) plus the in-memory Preview runs of this session. */
function useRows(): { rows: Row[]; loading: boolean; error: boolean } {
  const { siteId } = useActiveSite();
  const lib = useLibrary('report', siteId);
  const mem = useMemoryRuns();
  const summaries = useMemo(
    () =>
      [...(lib.data?.mine ?? []), ...(lib.data?.shared ?? [])].sort((a, b) =>
        (b.updatedAt ?? b.createdAt ?? '').localeCompare(a.updatedAt ?? a.createdAt ?? ''),
      ),
    [lib.data],
  );
  const docs = useQueries({
    queries: summaries.map((s) => ({
      queryKey: libraryItemKey(s.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => api.libraryItem(s.id, signal),
      staleTime: 30_000,
    })),
  });
  const rows: Row[] = [
    ...mem.map((m) => ({
      id: m.id,
      name: m.name,
      by: m.ownerName,
      createdAt: m.createdAt,
      savedAt: m.createdAt,
      doc: m.doc,
    })),
    ...summaries.map((s, i) => ({
      id: s.id,
      name: s.name,
      by: s.ownerName ?? '',
      createdAt: s.createdAt,
      savedAt: s.updatedAt ?? s.createdAt,
      summary: s,
      doc: docs[i]?.data?.doc,
    })),
  ].sort((a, b) => (iso(b.savedAt) || 0) - (iso(a.savedAt) || 0));
  return { rows, loading: lib.isPending, error: lib.isError };
}

function describe(doc: unknown): { template: string; preview: boolean; period: string } | null {
  const run = parseRunDoc(doc);
  if (!run) return null;
  const from = Date.parse(run.kind === 'energy' ? run.doc.period.from : run.doc.from);
  const to = Date.parse(run.kind === 'energy' ? run.doc.period.to : run.doc.to);
  const tpl = templateById(run.doc.template);
  return {
    template: tpl?.title ?? run.doc.template,
    preview: tpl?.preview ?? false,
    period: rangeText(from, to),
  };
}

function List() {
  const nav = useNavigate();
  const { rows, loading, error } = useRows();
  const go = (id: string) => nav(`/saved-reports/${id}`);
  return (
    <div className="rep-card rep-card-wide">
      <GadgetCard
        title="Saved Reports"
        subtitle="Report runs saved from the Reports tab. Select a row to preview it."
        subtitleTz={false}
        toCsv={() => ({
          headers: ['Name', 'Template', 'Period', 'Created by', 'Created at (PKT)'],
          rows: rows.map((r) => {
            const d = describe(r.doc);
            return [
              r.name,
              d?.template ?? '',
              d?.period ?? '',
              r.by,
              r.createdAt ? dateTimeText(Date.parse(r.createdAt)) : '',
            ];
          }),
          filename: 'saved-reports',
        })}
      >
        {() => (
          <div
            className="rep-tblwrap rep-listwrap"
            tabIndex={0}
            role="group"
            aria-label="Saved reports, scrollable"
          >
            {error ? (
              <div className="rep-error" role="alert">
                Saved reports could not be loaded. Try again in a moment.
              </div>
            ) : (
              <table className="rep-tbl rep-list" aria-label="Saved reports">
                <thead>
                  <tr>
                    {['Name', 'Template', 'Period', 'Created by', 'Created at (PKT)'].map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const d = describe(r.doc);
                    return (
                      <tr
                        key={r.id}
                        tabIndex={0}
                        className="rep-click"
                        onClick={() => go(r.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') go(r.id);
                        }}
                      >
                        <td>
                          <b>{r.name}</b>
                        </td>
                        <td>
                          {d?.template ?? '—'}
                          {d?.preview && (
                            <span className="rep-gb">
                              <PreviewBadge>Preview</PreviewBadge>
                            </span>
                          )}
                        </td>
                        <td>{d?.period ?? '—'}</td>
                        <td>{r.by}</td>
                        <td>{r.createdAt ? dateTimeText(Date.parse(r.createdAt)) : '—'}</td>
                      </tr>
                    );
                  })}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={5}>
                        {loading ? 'Loading saved reports…' : 'No saved reports yet. '}
                        {!loading && <Link to="/reports/energy-usage">Go to Reports</Link>}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}
      </GadgetCard>
    </div>
  );
}

function RunBody({
  run,
  name,
  by,
  at,
}: {
  run: RunDoc;
  name: string;
  by: string;
  at: string | null;
}) {
  const nav = useNavigate();
  const { siteId, site } = useActiveSite();
  const hier = useHierarchy(siteId);
  const cost = useStoredRunCost(run.kind === 'energy' ? run.doc : null);
  const meters = useMemo(
    () => hier.data?.nodes.filter((n) => n.kind === 'meter' && !n.isTotal).map((n) => n.name) ?? [],
    [hier.data],
  );
  const tpl = templateById(run.doc.template)!;
  const from = Date.parse(run.kind === 'energy' ? run.doc.period.from : run.doc.from);
  const to = Date.parse(run.kind === 'energy' ? run.doc.period.to : run.doc.to);
  const generatedAt = Date.parse(run.doc.generatedAt);
  const settingsFactor = run.kind === 'energy' ? (run.doc.emissionFactorKgPerKwh ?? null) : null;
  const view = useMemo(
    () =>
      run.kind === 'energy'
        ? energyView(run.doc, cost, settingsFactor)
        : sampleView({
            template: run.doc.template,
            from,
            to,
            grain: run.doc.rollup,
            meters,
            now: generatedAt,
          }),
    [run, cost, settingsFactor, from, to, meters, generatedAt],
  );
  const meta: ReportMeta = {
    title: tpl.title,
    preview: tpl.preview,
    siteName: run.kind === 'energy' ? run.doc.siteName : (site?.name ?? ''),
    generatedText: `Generated ${dateTimeText(generatedAt)} (Pakistan Time)`,
    sourcesText:
      run.kind === 'energy' ? run.doc.sources.map((s) => s.label).join(', ') : run.doc.sourcesText,
    periodText: `${rangeText(from, to)} (Pakistan Time)`,
    rollupText: rollupText(run.doc.rollup),
  };
  return (
    <ReportDocument
      meta={meta}
      view={view}
      above={
        <div className="rep-savedinfo rep-noprint">
          <b>{name}</b>
          <span>
            Saved by {by} on {at ? dateTimeText(Date.parse(at)) : '—'} (Pakistan Time)
          </span>
        </div>
      }
      toolbar={{
        back: { label: 'Back to saved reports', onClick: () => nav('/saved-reports') },
        onCsv: () =>
          run.kind === 'energy'
            ? downloadText(reportFileName(run.doc), reportCsv(run.doc))
            : downloadCsv(
                `${tpl.slug}-${run.doc.from.slice(0, 10)}.csv`,
                toCsv({ header: view.headers, rows: csvRows(view) }),
              ),
      }}
    />
  );
}

function StoredRun({ id }: { id: string }) {
  const q = useLibraryItem(id);
  if (q.isPending)
    return (
      <div className="rep-loading" role="status">
        Loading saved report…
      </div>
    );
  const run = q.data ? parseRunDoc(q.data.doc) : null;
  if (!q.data || !run) return <div className="rep-empty">Saved report not found.</div>;
  return <RunBody run={run} name={q.data.name} by={q.data.ownerName ?? ''} at={q.data.createdAt} />;
}

function MemoryRunView({ id }: { id: string }) {
  useMemoryRuns();
  const m = memoryRun(id);
  if (!m) return <div className="rep-empty">Saved report not found.</div>;
  return (
    <RunBody
      run={{ kind: 'preview', doc: m.doc }}
      name={m.name}
      by={m.ownerName}
      at={m.createdAt}
    />
  );
}

/** Saved Reports tab: the run list, and one run opened as generated (`/saved-reports/:id`). */
export function SavedReportsEntry() {
  const { pathname } = useLocation();
  const id = parseV2Route(pathname)?.item ?? 'index';
  return (
    <div className="rep-page">
      {id === 'index' ? (
        <List />
      ) : id.startsWith('preview-') ? (
        <MemoryRunView id={id} />
      ) : (
        <StoredRun id={id} />
      )}
    </div>
  );
}
