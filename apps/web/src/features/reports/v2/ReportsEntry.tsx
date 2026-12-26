import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import {
  reportMidnightNote,
  type EnergyUsageReportDoc,
  type PeriodCut,
  type ServerReportDoc,
} from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { parseV2Route } from '@/app/shell/librarySpec';
import { toCsv } from '@/features/dashboards/gadgets/csv';
import { reportCsv, reportFileName } from '@/features/reports/energy-usage/model';
import { downloadText } from './export';
import { DownloadMenu } from './DownloadMenu';
import { downloadText as statusText, useReportDownload } from './useReportDownload';
import { REPORT_TOO_LARGE_TO_SAVE, reportParams, tooLargeToSave } from './api';
import { toSiteIso } from '@/features/energy/model';
import { useCreateLibraryItem } from '@/shared/library/useLibrary';
import { useCalendarCut } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import { ParamsForm, initialForm, type FormState } from './ParamsForm';
import { ReportDocument } from './ReportDocument';
import { clampToToday, effectiveRollup, periodName, rangeText, reportRange } from './periods';
import { useServerReport } from './useServerReport';
import { templateBySlug, type ReportTemplate } from './templates';
import { lostAnswerText } from '@/shared/api/lostAnswer';
import { costSnapshot, useEnergyReport, type RunParams } from './useEnergyReport';
import {
  csvRows,
  dateTimeText,
  energyView,
  modelMeta,
  modelView,
  rollupText,
  type ReportMeta,
  type ReportView,
} from './view';
import './reports-v2.css';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

/** Parameters survive switching between templates and tabs for the session (mockup `state[tplId]`). */
const memory = new Map<string, FormState>();
/** Run ids are unique for the session, so a run's cached answer is never taken for a later run's. */
let runSeq = 0;

interface Run extends RunParams {
  /** The template this run was started for: a run is shown only under it. */
  tplId: string;
  saveAfter: boolean;
  /** Shown with the report, e.g. the hourly fallback. */
  notice: string | null;
}

const withNotice = (v: ReportView, notice: string | null): ReportView =>
  notice ? { ...v, notes: [notice, ...v.notes] } : v;

const saveName = (tpl: ReportTemplate, preset: string, from: number, to: number) =>
  `${tpl.title} - ${periodName(preset, { from, to })}`;

export function energyMeta(
  doc: EnergyUsageReportDoc,
  tpl: ReportTemplate,
  cut: PeriodCut | null,
): ReportMeta {
  return {
    periodNote: reportMidnightNote(
      doc.period.preset,
      Date.parse(doc.period.from),
      Date.parse(doc.period.to),
      cut,
      Date.now(),
    ),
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
  const calendar = useCalendarCut();
  const { can } = useAuth();
  const { siteId } = useActiveSite();
  const rep = useEnergyReport(run);
  const dl = useReportDownload(useMemo(() => reportParams(tpl, run, siteId), [tpl, run, siteId]));
  const create = useCreateLibraryItem();
  const mayStore = can('library.write.private');
  const once = useOneAtATime();
  const savedFor = useRef(0);
  const [tooBig, setTooBig] = useState(false);
  // Save was asked for (the card's Save button, or the button before the cost answered): done once the cost is known.
  const [wanted, setWanted] = useState(run.saveAfter);
  const doc = rep.state === 'ready' ? rep.doc : null;
  const costTile = rep.state === 'ready' ? rep.cost : null;
  // A run stores its cost with it; the automatic save waits until the cost has answered.
  const costKnown = costTile !== null && costTile.state !== 'loading';

  const save = () => {
    if (!doc) return;
    savedFor.current = run.id;
    const cost = costTile ? costSnapshot(costTile, Date.now()) : undefined;
    const body = {
      kind: 'report' as const,
      scope: 'private' as const,
      siteId,
      name: saveName(tpl, run.preset, run.from, run.to),
      folder: tpl.title,
      doc: cost ? { ...doc, cost } : doc,
    };
    const big = tooLargeToSave(body);
    setTooBig(big);
    if (!big) void once(() => create.mutateAsync(body).catch(() => undefined));
  };
  useEffect(() => {
    if (!doc || !costKnown || !wanted || !mayStore || savedFor.current === run.id) return;
    save();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per run
  }, [doc, costKnown, wanted, run.id, mayStore, siteId]);

  const view: ReportView | null = useMemo(
    () =>
      rep.state === 'ready'
        ? withNotice(energyView(rep.doc, rep.cost, rep.factor, rep.overlap), run.notice)
        : null,
    [rep, run.notice],
  );
  if (rep.state === 'blocked')
    return (
      <div className="rep-gen">
        <div className="rep-toolbar rep-noprint">
          <button type="button" className="btn-ghost" onClick={onBack}>
            Back to parameters
          </button>
        </div>
        <div className="rep-error" role="alert">
          The report could not be generated: {rep.message}
        </div>
      </div>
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
          {rep.tooBig ? (
            <>The report could not be generated: {rep.tooBig}</>
          ) : (
            <>
              The report could not be generated: the energy service did not answer.{' '}
              <button type="button" className="btn-ghost" onClick={rep.retry}>
                Try again
              </button>
            </>
          )}
        </div>
      </div>
    );
  if (!doc || !view)
    return (
      <div className="rep-loading" role="status" aria-busy="true">
        Generating report…
      </div>
    );
  return (
    <ReportDocument
      meta={energyMeta(doc, tpl, calendar)}
      view={view}
      toolbar={{
        back: { label: 'Back to parameters', onClick: onBack },
        save: (
          <SaveControls
            mayStore={mayStore}
            create={{ ...create, isPending: create.isPending || (wanted && !costKnown) }}
            save={() => (costKnown ? save() : setWanted(true))}
            tooBig={tooBig}
          />
        ),
        onCsv: () => downloadText(reportFileName(doc), reportCsv(doc)),
        files: fileControls(dl),
      }}
    />
  );
}

/** The Download menu and its status line (server files), shared by every template. */
function fileControls(dl: ReturnType<typeof useReportDownload>) {
  const text = statusText(dl.state);
  return {
    status: (
      <span className="rep-msg" role="status">
        {text}
      </span>
    ),
    menu: <DownloadMenu formats={dl.formats} busy={dl.busy} onPick={(f) => void dl.request(f)} />,
  };
}

/** Save button and its status line, shared by every template. */
function SaveControls({
  mayStore,
  create,
  save,
  tooBig = false,
}: {
  mayStore: boolean;
  create: { isError: boolean; error: unknown; isSuccess: boolean; isPending: boolean };
  save: () => void;
  tooBig?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLSpanElement>(null);
  // the button is off while the save runs, which drops keyboard focus to the top of the page: take it back
  const done = create.isError || create.isSuccess;
  useEffect(() => {
    const at = document.activeElement;
    if (!done || (at !== document.body && at !== button.current)) return;
    (button.current?.disabled ? message.current : button.current)?.focus();
  }, [done]);
  const status = !mayStore
    ? 'Not saved: your role cannot save reports.'
    : tooBig
      ? REPORT_TOO_LARGE_TO_SAVE
      : create.isError
        ? (lostAnswerText(create.error) ?? 'This run could not be saved.')
        : create.isSuccess
          ? 'Saved to Saved Reports.'
          : create.isPending
            ? 'Saving…'
            : null;
  return (
    <>
      {status && (
        <span
          ref={message}
          tabIndex={-1}
          className={create.isError && mayStore && !tooBig ? 'rep-msg rep-msg-bad' : 'rep-msg'}
          role={create.isError && mayStore && !tooBig ? 'alert' : 'status'}
        >
          {status}
        </span>
      )}
      <button
        ref={button}
        type="button"
        className="btn-ghost"
        disabled={!mayStore || create.isPending || create.isSuccess}
        title={mayStore ? undefined : 'Your role cannot save reports'}
        onClick={save}
      >
        Save
      </button>
    </>
  );
}

/** Templates 2 to 6: built by the server (`POST /reports/preview`); Save stores the model as it was shown. */
function ServerRun({ tpl, run, onBack }: { tpl: ReportTemplate; run: Run; onBack: () => void }) {
  const { can, me } = useAuth();
  const { siteId } = useActiveSite();
  const rep = useServerReport(tpl, run);
  const dl = useReportDownload(rep.state === 'ready' ? rep.params : null);
  const create = useCreateLibraryItem();
  const mayStore = can('library.write.private');
  const once = useOneAtATime();
  const savedFor = useRef(0);
  const [tooBig, setTooBig] = useState(false);
  const ready = rep.state === 'ready' ? rep : null;

  const save = () => {
    if (!ready) return;
    const doc: ServerReportDoc = {
      schemaVersion: 1,
      template: tpl.id as ServerReportDoc['template'],
      params: ready.params,
      model: ready.model,
      generatedAt: ready.model.generatedAt,
      generatedBy: ready.model.generatedBy || (me?.user.displayName ?? 'Unknown'),
    };
    const body = {
      kind: 'report' as const,
      scope: 'private' as const,
      siteId,
      name: saveName(tpl, run.preset, run.from, run.to),
      folder: tpl.title,
      doc,
    };
    const big = tooLargeToSave(body);
    setTooBig(big);
    if (!big) void once(() => create.mutateAsync(body).catch(() => undefined));
  };
  useEffect(() => {
    if (!ready || !run.saveAfter || !mayStore || savedFor.current === run.id) return;
    savedFor.current = run.id;
    save();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per run
  }, [ready, run.saveAfter, run.id, mayStore, siteId]);

  const view: ReportView | null = useMemo(
    () => (ready ? withNotice(modelView(ready.model), run.notice) : null),
    [ready, run.notice],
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
          {rep.message}{' '}
          <button type="button" className="btn-ghost" onClick={rep.retry}>
            Try again
          </button>
        </div>
      </div>
    );
  if (!ready || !view)
    return (
      <div className="rep-loading" role="status" aria-busy="true">
        {rep.state === 'loading' && rep.waiting
          ? 'Waiting for your previous preview to finish…'
          : 'Generating report…'}
      </div>
    );
  return (
    <ReportDocument
      meta={modelMeta(ready.model, tpl.title, tpl.preview)}
      view={view}
      toolbar={{
        back: { label: 'Back to parameters', onClick: onBack },
        save: <SaveControls mayStore={mayStore} create={create} save={save} tooBig={tooBig} />,
        onCsv: () =>
          downloadText(
            `${tpl.slug}-${toSiteIso(run.from).slice(0, 10)}.csv`,
            toCsv({ header: view.headers, rows: csvRows(view) }),
          ),
        files: fileControls(dl),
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
  // The site's production calendar: the report period is cut on it (F-1c).
  const calendar = useCalendarCut();
  const cut = useMemo(
    () => ({ rules: calendar.rules, timeZone: calendar.timeZone }),
    [calendar.rules, calendar.timeZone],
  );

  // A new template starts at its parameter card.
  useEffect(() => {
    setRun(null);
    setMessage(null);
  }, [slug]);

  // Generate before the calendar has loaded waits for it: the period is cut on the site's day start.
  const [asked, setAsked] = useState<{ save: boolean } | null>(null);
  const startRef = useRef<(saveAfter: boolean) => void>(() => undefined);
  useEffect(() => {
    if (asked && calendar.settled) {
      setAsked(null);
      startRef.current(asked.save);
    }
  }, [asked, calendar.settled]);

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
    const base = reportRange(
      form.preset,
      Date.now(),
      { from: form.from, to: form.to },
      cut,
      tpl.id,
    );
    if (!base) return;
    const t = Date.now();
    const r = clampToToday(base, t);
    const rollup = effectiveRollup(r, form.rollup);
    if (rollup !== form.rollup) memory.set(tpl.id, { ...form, rollup });
    setMessage(null);
    setRun({
      id: ++runSeq,
      tplId: tpl.id,
      now: t,
      selection: [...form.sel],
      preset: form.preset,
      from: r.from,
      to: r.to,
      cut: r.cut ?? null,
      rollup,
      generatedBy: me?.user.displayName ?? 'Unknown',
      saveAfter,
      notice:
        rollup !== form.rollup
          ? 'Hourly rollup is limited to 7 days, so this report uses Daily.'
          : null,
    });
  };

  startRef.current = start;

  // A run belongs to the template it was started for: after a template switch it is never shown (the reset
  // effect above clears it a render later).
  if (run && run.tplId === tpl.id) {
    const back = () => setRun(null);
    return (
      <div className="rep-page">
        {tpl.id === 'energy_usage' ? (
          <EnergyRun key={run.id} tpl={tpl} run={run} onBack={back} />
        ) : (
          <ServerRun key={run.id} tpl={tpl} run={run} onBack={back} />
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
        onGenerate={() => setAsked({ save: false })}
        onSave={() => setAsked({ save: true })}
        saveReason={mayStore ? null : 'Your role cannot save reports'}
        message={message}
        now={now}
      />
    </div>
  );
}
