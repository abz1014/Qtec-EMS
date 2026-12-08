import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/shared/api/client';
import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { parseV2Route } from '@/app/shell/librarySpec';
import { GadgetCard, PreviewBadge } from '@/design/gadget';
import { downloadCsv, toCsv } from '@/features/dashboards/gadgets/csv';
import { reportCsv, reportFileName } from '@/features/reports/energy-usage/model';
import { downloadText } from '@/features/reports/energy-usage/ReportView';
import { useHierarchy } from '@/shared/hierarchy';
import { libraryItemKey, useLibrary, useLibraryItem } from '@/shared/library/useLibrary';
import { useActiveSite } from '@/shared/site';
import { ReportDocument } from './ReportDocument';
import { rangeText } from './periods';
import {
  loadDocs,
  memoryRun,
  parseRunDoc,
  periodCell,
  useMemoryRuns,
  type RunDoc,
} from './savedRuns';
import { sampleView } from './sample';
import { templateById, templateByTitle } from './templates';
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
  const rows: Row[] = [
    ...mem.map((m) => ({
      id: m.id,
      name: m.name,
      by: m.ownerName,
      createdAt: m.createdAt,
      savedAt: m.createdAt,
      doc: m.doc,
    })),
    ...summaries.map((s) => ({
      id: s.id,
      name: s.name,
      by: s.ownerName ?? '',
      createdAt: s.createdAt,
      savedAt: s.updatedAt ?? s.createdAt,
      summary: s,
    })),
  ].sort((a, b) => (iso(b.savedAt) || 0) - (iso(a.savedAt) || 0));
  return { rows, loading: lib.isPending, error: lib.isError };
}

/** Template and badge come from the list summary (its folder is the template title); no document is read. */
function templateOf(r: Row): { template: string; preview: boolean } {
  if (r.doc !== undefined) {
    const run = parseRunDoc(r.doc);
    const t = run ? templateById(run.doc.template) : undefined;
    if (t) return { template: t.title, preview: t.preview };
  }
  const t = r.summary ? templateByTitle(r.summary.folder) : undefined;
  return { template: t?.title ?? r.summary?.folder ?? '', preview: t?.preview ?? false };
}

/** True once the element has scrolled into view (always true where IntersectionObserver is missing). */
function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (seen || !el) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true));
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

/** The period needs the document, so it is fetched only for a row that is on screen. */
function PeriodCell({ row }: { row: Row }) {
  const [ref, seen] = useSeen<HTMLTableCellElement>();
  const q = useLibraryItem(seen && row.doc === undefined && row.summary ? row.id : null);
  const doc = row.doc ?? q.data?.doc;
  // While the document is on its way the period is not known yet: say so instead of showing "—" (no period).
  const waiting = doc === undefined && row.summary !== undefined && !q.isError;
  return (
    <td ref={ref} aria-busy={waiting || undefined}>
      {waiting ? '…' : periodCell(doc)}
    </td>
  );
}

function List() {
  const nav = useNavigate();
  const { rows, loading, error } = useRows();
  const go = (id: string) => nav(`/saved-reports/${id}`);
  const qc = useQueryClient();
  const [, refresh] = useState(0);
  const cachedDoc = (r: Row) =>
    r.doc ?? qc.getQueryData<{ doc: unknown }>(libraryItemKey(r.id))?.doc;
  // Rows whose document could not be loaded stay in the export with "—" as their Period.
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const missing = rows.filter(
    (r) => r.doc === undefined && cachedDoc(r) === undefined && !failed.has(r.id),
  );
  // The period needs each document. Hovering or focusing the card loads the missing ones, and Export CSV
  // is off until they have all answered.
  const warm = () => {
    if (missing.length === 0) return;
    void loadDocs(
      missing.map((r) => r.id),
      (id) =>
        qc.fetchQuery({
          queryKey: libraryItemKey(id),
          queryFn: ({ signal }) => api.libraryItem(id, signal),
          staleTime: 30_000,
        }),
    ).then((bad) => {
      if (bad.length > 0) setFailed((prev) => new Set([...prev, ...bad]));
      refresh((n) => n + 1);
    });
  };
  return (
    <div className="rep-card rep-card-wide" onPointerOver={warm} onFocusCapture={warm}>
      <GadgetCard
        title="Saved Reports"
        subtitle="Report runs saved from the Reports tab. Select a row to preview it."
        subtitleTz={false}
        toCsv={() =>
          missing.length > 0
            ? null
            : {
                headers: ['Name', 'Template', 'Period', 'Created by', 'Created at (PKT)'],
                rows: rows.map((r) => {
                  return [
                    r.name,
                    templateOf(r).template,
                    periodCell(cachedDoc(r)),
                    r.by,
                    r.createdAt ? dateTimeText(Date.parse(r.createdAt)) : '',
                  ];
                }),
                filename: 'saved-reports',
              }
        }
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
                    const d = templateOf(r);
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
                          {d.preview && (
                            <span className="rep-gb">
                              <PreviewBadge>Preview</PreviewBadge>
                            </span>
                          )}
                        </td>
                        <PeriodCell row={r} />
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
        <>
          <h1 className="sr-only">Saved Reports</h1>
          <List />
        </>
      ) : id.startsWith('preview-') ? (
        <MemoryRunView id={id} />
      ) : (
        <StoredRun id={id} />
      )}
    </div>
  );
}
