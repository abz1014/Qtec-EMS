import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import type { EnergyUsageReportDoc } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { parseV2Route } from '@/app/shell/librarySpec';
import { downloadCsv, toCsv } from '@/features/dashboards/gadgets/csv';
import { reportCsv, reportFileName } from '@/features/reports/energy-usage/model';
import { downloadText } from '@/features/reports/energy-usage/ReportView';
import { toSiteIso } from '@/features/energy/model';
import { useCreateLibraryItem } from '@/shared/library/useLibrary';
import { useHierarchy } from '@/shared/hierarchy';
import { useActiveSite } from '@/shared/site';
import { ParamsForm, initialForm, type FormState } from './ParamsForm';
import { ReportDocument } from './ReportDocument';
import { clampToToday, effectiveRollup, periodName, rangeText, reportRange } from './periods';
import { addMemoryRun, type PreviewRunDoc } from './savedRuns';
import { sampleView } from './sample';
import { templateBySlug, type ReportTemplate } from './templates';
import { useEnergyReport, type RunParams } from './useEnergyReport';
import {
  csvRows,
  dateTimeText,
  energyView,
  rollupText,
  type ReportMeta,
  type ReportView,
} from './view';
import './reports-v2.css';

/** Parameters survive switching between templates and tabs for the session (mockup `state[tplId]`). */
const memory = new Map<string, FormState>();

interface Run extends RunParams {
  saveAfter: boolean;
  /** Shown with the report, e.g. the hourly fallback. */
  notice: string | null;
}

const withNotice = (v: ReportView, notice: string | null): ReportView =>
  notice ? { ...v, notes: [notice, ...v.notes] } : v;

const saveName = (tpl: ReportTemplate, preset: string, from: number, to: number) =>
  `${tpl.title} - ${periodName(preset, { from, to })}`;

function energyMeta(doc: EnergyUsageReportDoc, tpl: ReportTemplate): ReportMeta {
  return {
    title: tpl.title,
    preview: false,
    siteName: doc.siteName,
    generatedText: `Generated ${dateTimeText(Date.parse(doc.generatedAt))} (Pakistan Time)`,
    sourcesText: doc.sources.map((s) => s.label).join(', '),
    periodText: `${rangeText(Date.parse(doc.period.from), Date.parse(doc.period.to))} (Pakistan Time)`,
    rollupText: rollupText(doc.rollup),
  };
}

function EnergyRun({ tpl, run, onBack }: { tpl: ReportTemplate; run: Run; onBack: () => void }) {
  const { can } = useAuth();
  const { siteId } = useActiveSite();
  const rep = useEnergyReport(run);
  const create = useCreateLibraryItem();
  const mayStore = can('library.write.private');
  const savedFor = useRef(0);
  const doc = rep.state === 'ready' ? rep.doc : null;

  const save = () => {
    if (!doc) return;
    create.mutate({
      kind: 'report',
      scope: 'private',
      siteId,
      name: saveName(tpl, run.preset, run.from, run.to),
      folder: tpl.title,
      doc,
    });
  };
  useEffect(() => {
    if (!doc || !run.saveAfter || !mayStore || savedFor.current === run.id) return;
    savedFor.current = run.id;
    save();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per run
  }, [doc, run.saveAfter, run.id, mayStore, siteId]);

  const view: ReportView | null = useMemo(
    () =>
      rep.state === 'ready'
        ? withNotice(energyView(rep.doc, rep.cost, rep.factor, rep.overlap), run.notice)
        : null,
    [rep, run.notice],
  );
  if (rep.state === 'error')
    return (
      <div className="rep-gen">
        <div className="rep-toolbar rep-noprint">
          <button type="button" className="btn-ghost" onClick={onBack}>
            Back to parameters
          </button>
        </div>
        <div className="rep-error" role="alert">
          The report could not be generated: the energy service did not answer.{' '}
          <button type="button" className="btn-ghost" onClick={rep.retry}>
            Try again
          </button>
        </div>
      </div>
    );
  if (!doc || !view)
    return (
      <div className="rep-loading" role="status" aria-busy="true">
        Generating report…
      </div>
    );
  const status = !mayStore
    ? 'Not saved: your role cannot save reports.'
    : create.isError
      ? 'This run could not be saved.'
      : create.isSuccess
        ? 'Saved to Saved Reports.'
        : create.isPending
          ? 'Saving…'
          : null;
  return (
    <ReportDocument
      meta={energyMeta(doc, tpl)}
      view={view}
      toolbar={{
        back: { label: 'Back to parameters', onClick: onBack },
        save: (
          <>
            {status && (
              <span className="rep-msg" role="status">
                {status}
              </span>
            )}
            <button
              type="button"
              className="btn-ghost"
              disabled={!mayStore || create.isPending || create.isSuccess}
              title={mayStore ? undefined : 'Your role cannot save reports'}
              onClick={save}
            >
              Save
            </button>
          </>
        ),
        onCsv: () => downloadText(reportFileName(doc), reportCsv(doc)),
      }}
    />
  );
}

function PreviewRun({ tpl, run, onBack }: { tpl: ReportTemplate; run: Run; onBack: () => void }) {
  const { siteId, site } = useActiveSite();
  const hier = useHierarchy(siteId);
  const meters = useMemo(
    () =>
      hier.data
        ? hier.data.nodes.filter((n) => n.kind === 'meter' && !n.isTotal).map((n) => n.name)
        : [],
    [hier.data],
  );
  const view = useMemo(
    () =>
      withNotice(
        sampleView({
          template: tpl.id as Exclude<typeof tpl.id, 'energy_usage'>,
          from: run.from,
          to: run.to,
          grain: run.rollup,
          meters,
          now: run.now,
        }),
        run.notice,
      ),
    [tpl, run, meters],
  );
  const [saved, setSaved] = useState(false);
  const srcText =
    run.selection.length === 0
      ? 'Site total'
      : run.selection.map((id) => hier.index?.byId.get(id)?.name ?? id).join(', ');
  const doSave = () => {
    const doc: PreviewRunDoc = {
      schemaVersion: 1,
      template: tpl.id as PreviewRunDoc['template'],
      preview: true,
      preset: run.preset,
      from: toSiteIso(run.from),
      to: toSiteIso(run.to),
      rollup: run.rollup,
      sourcesText: srcText,
      generatedAt: toSiteIso(run.now),
      generatedBy: run.generatedBy,
    };
    addMemoryRun({
      name: saveName(tpl, run.preset, run.from, run.to),
      ownerName: run.generatedBy,
      createdAt: doc.generatedAt,
      doc,
    });
    setSaved(true);
  };
  const didAuto = useRef(0);
  useEffect(() => {
    if (run.saveAfter && didAuto.current !== run.id) {
      didAuto.current = run.id;
      doSave();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per run
  }, [run.id, run.saveAfter]);
  const meta: ReportMeta = {
    title: tpl.title,
    preview: true,
    siteName: site?.name ?? '',
    generatedText: `Generated ${dateTimeText(run.now)} (Pakistan Time)`,
    sourcesText: srcText,
    periodText: `${rangeText(run.from, run.to)} (Pakistan Time)`,
    rollupText: rollupText(run.rollup),
  };
  return (
    <ReportDocument
      meta={meta}
      view={view}
      toolbar={{
        back: { label: 'Back to parameters', onClick: onBack },
        save: (
          <>
            {saved && (
              <span className="rep-msg" role="status">
                Saved to Saved Reports (kept until reload).
              </span>
            )}
            <button type="button" className="btn-ghost" disabled={saved} onClick={doSave}>
              Save
            </button>
          </>
        ),
        onCsv: () =>
          downloadCsv(
            `${tpl.slug}-${toSiteIso(run.from).slice(0, 10)}.csv`,
            toCsv({ header: view.headers, rows: csvRows(view) }),
          ),
      }}
    />
  );
}

/** Reports tab (redesign): parameter card, then the generated report. Energy Usage is real; the rest are Preview samples. */
export function ReportsEntry() {
  const { pathname } = useLocation();
  const slug = parseV2Route(pathname)?.item ?? '';
  const tpl = templateBySlug(slug);
  const { me, can } = useAuth();
  const [now] = useState(() => Date.now());
  const [forms, setForms] = useState(0);
  const [run, setRun] = useState<Run | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const counter = useRef(0);

  // A new template starts at its parameter card.
  useEffect(() => {
    setRun(null);
    setMessage(null);
  }, [slug]);

  if (!tpl) return <Navigate to="/reports/energy-usage" replace />;
  const form = memory.get(tpl.id) ?? initialForm(now);
  const change = (f: FormState) => {
    memory.set(tpl.id, f);
    setForms((n) => n + 1);
    setMessage(null);
  };
  void forms;
  const mayStore = can('library.write.private');
  const start = (saveAfter: boolean) => {
    const base = reportRange(form.preset, Date.now(), { from: form.from, to: form.to });
    if (!base) return;
    const t = Date.now();
    const r = clampToToday(base, t);
    const rollup = effectiveRollup(r, form.rollup);
    if (rollup !== form.rollup) memory.set(tpl.id, { ...form, rollup });
    setMessage(null);
    setRun({
      id: ++counter.current,
      now: t,
      selection: [...form.sel],
      preset: form.preset,
      from: r.from,
      to: r.to,
      rollup,
      generatedBy: me?.user.displayName ?? 'Unknown',
      saveAfter,
      notice:
        rollup !== form.rollup
          ? 'Hourly rollup is limited to 7 days, so this report uses Daily.'
          : null,
    });
  };

  if (run) {
    const back = () => setRun(null);
    return (
      <div className="rep-page">
        {tpl.id === 'energy_usage' ? (
          <EnergyRun key={run.id} tpl={tpl} run={run} onBack={back} />
        ) : (
          <PreviewRun key={run.id} tpl={tpl} run={run} onBack={back} />
        )}
      </div>
    );
  }
  return (
    <div className="rep-page">
      <h1 className="sr-only">{tpl.title}</h1>
      <ParamsForm
        tpl={tpl}
        form={form}
        onChange={change}
        onGenerate={() => start(false)}
        onSave={() => start(true)}
        saveReason={mayStore || tpl.preview ? null : 'Your role cannot save reports'}
        message={message}
        now={now}
      />
    </div>
  );
}
