import { useEffect, useMemo, useState } from 'react';
import {
  costPeriodCut,
  resolvePeriod,
  safeParseDashboardDoc,
  type DashboardDoc,
  type GadgetDoc,
  type PeriodCut,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { GadgetCard, GadgetGrid, PeriodCutContext, usePeriodCutContext } from '@/design/gadget';
import { periodRangeText } from '@/design/gadget/periodText';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { ApiError } from '@/shared/api/client';
import { useLibraryItem } from '@/shared/library/useLibrary';
import { useTariffPreviewBadge } from '../gadgets/cost/useTariffPreviewBadge';
import { getV2Gadget } from '../gadgets/registry';
import { ENERGY_GADGET_PERIOD, GadgetHeldNote } from './heldNote';
import { incomerNote } from './incomerNote';

/** Library id of a system dashboard (`sys-<folder>-<item>`, SD1); other ids are stored items as they are. */
export const dashboardDocId = (folder: string, item: string) =>
  folder === 'my' ? item : `sys-${folder}-${item}`;

/** HH:MM in site time (Pakistan, UTC+5, no DST). */
const hhmm = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

/** Fills the subtitle tokens the system dashboards carry: `{range}`, `{start}` (period start time), `{end}`. */
export function fillSubtitle(
  subtitle: string,
  period: PeriodPreset | null,
  rangeText: string,
  now: number,
  cut?: PeriodCut | null,
): string {
  const r = period ? resolvePeriod(period, now, 'none', cut ?? undefined) : null;
  return subtitle
    .replaceAll('{range}', rangeText)
    .replaceAll('{start}', r ? hhmm(r.current.from) : '')
    .replaceAll('{end}', r ? hhmm(Math.min(r.current.to, now)) : '');
}

function Body({ g, period, maximized, hierarchy, hierarchyState }: BodyArgs) {
  const def = getV2Gadget(g.type);
  const sources = useMemo(
    () => resolveGadgetSources(g.sources, hierarchy, { allMeters: def?.allMeters }),
    [g.sources, hierarchy, def?.allMeters],
  );
  // Bodies wait for the hierarchy: without it the sources resolve to every meter and a parent meter and its
  // sub-meters would be summed. When it fails to load every gadget shows the error: with no hierarchy the sources
  // resolve to all enabled meters, which double counts. Only fleet gadgets (`allMeters`) read every meter by design.
  if (hierarchyState === 'pending')
    return <div data-fidelity="chart" className="chart" aria-busy="true" />;
  if (hierarchyState === 'error' && !def?.allMeters)
    return (
      <div className="chart" role="alert">
        Could not load the site hierarchy.
      </div>
    );
  if (!def) return <div data-fidelity="chart" className="chart" />;
  return <def.Body doc={g} period={period} maximized={maximized} sources={sources} />;
}
type BodyArgs = {
  g: GadgetDoc;
  period: PeriodPreset | null;
  maximized: boolean;
  hierarchy: ReturnType<typeof useHierarchy>['data'];
  hierarchyState: 'pending' | 'error' | 'ready';
};

/**
 * One card. The selected period is kept here (view state, never saved) and drives the subtitle tokens, the
 * CSV, the maximize detail and the body, so `{start}`/`{end}` follow a period change.
 */
function GadgetCell({
  g,
  now,
  hierarchy,
  hierarchyState,
  onEdit,
  editDisabledReason,
}: {
  g: GadgetDoc;
  now?: number;
  hierarchy: BodyArgs['hierarchy'];
  hierarchyState: BodyArgs['hierarchyState'];
  onEdit?: (g: GadgetDoc) => void;
  editDisabledReason?: string;
}) {
  const calendar = usePeriodCutContext();
  const initial = g.period ?? g.periods?.[0] ?? null;
  const [period, setPeriod] = useState<PeriodPreset | null>(initial);
  // A saved change of the document's default period (after an edit) resets the view choice.
  useEffect(() => setPeriod(initial), [initial]);
  // the held-readings sentence of this card's figures, for its CSV
  const [heldText, setHeldText] = useState<string | null>(null);
  const hasPeriods = (g.periods?.length ?? 0) > 0;
  // A gadget with a period but no picker still shows its range line (the mockup does); weather has none.
  const showRange = g.type !== 'weather';
  const def = getV2Gadget(g.type);
  // only the cards that read production days show them: the demand gadget stays on midnight dates, and a cost card
  // does for its billing-month periods
  const cut =
    def?.midnightPeriods || (period && def?.midnightFor?.includes(period))
      ? null
      : def?.costPeriods && period
        ? (costPeriodCut(period, now ?? Date.now(), calendar) ?? null)
        : calendar;
  // Preview badge of the cost gadgets while the tariff is unset (a document badge wins).
  const tariffBadge = useTariffPreviewBadge(!!def?.previewWhenTariffUnset && !g.badge);
  const badge = g.badge ?? tariffBadge;
  const sub = g.subtitle;
  const sources = () => resolveGadgetSources(g.sources, hierarchy);
  // figures read from the feeders of a missing incomer say so, on the card, maximised and in its CSV
  const feeders = (p: PeriodPreset | null) =>
    incomerNote({
      g,
      period: p,
      cut,
      sources: sources(),
      hierarchy,
      ...(now != null ? { now } : {}),
    });
  const held = !!ENERGY_GADGET_PERIOD[g.type] && hierarchyState !== 'pending';
  const notes = [heldText, feeders(period)].filter(Boolean).join(' ');
  return (
    <PeriodCutContext.Provider value={cut}>
      <GadgetCard
        title={g.title}
        {...(badge ? { badge } : {})}
        // a doc subtitle that already names the time zone must not get " (Pakistan Time)" appended again
        {...(sub?.includes('Pakistan Time') ? { subtitleTz: false } : {})}
        {...(sub
          ? {
              subtitle: (range: string) =>
                fillSubtitle(
                  sub,
                  period,
                  // a gadget without a period list has no card period: the range comes from its doc period
                  range || (period ? periodRangeText(period, now ?? Date.now(), cut) : ''),
                  now ?? Date.now(),
                  cut,
                ),
            }
          : {})}
        periods={g.periods ?? []}
        csvNote={notes || null}
        notice={(p: PeriodPreset | null, info: { maximized: boolean }) => {
          const note = feeders(p);
          return (
            <>
              {note && (
                <p className="held-note" role="note" data-testid="incomer-note">
                  {note}
                </p>
              )}
              {held && (
                <GadgetHeldNote
                  maximized={info.maximized}
                  // the grid card's note is always there, so it alone feeds the CSV
                  {...(info.maximized ? {} : { onText: setHeldText })}
                  g={g}
                  period={p}
                  cut={cut}
                  sources={sources()}
                  hierarchy={hierarchy}
                  {...(now != null ? { now } : {})}
                />
              )}
            </>
          );
        }}
        {...((hasPeriods || showRange) && period ? { period } : {})}
        {...(hasPeriods ? { onPeriodChange: setPeriod } : {})}
        {...(g.trendId ? { trendId: g.trendId } : {})}
        {...(now != null ? { now } : {})}
        {...(onEdit ? { onEdit: () => onEdit(g) } : {})}
        {...(editDisabledReason ? { editDisabledReason } : {})}
        {...(def?.toCsv
          ? {
              toCsv: (p: PeriodPreset | null) =>
                def.toCsv!({ doc: g, period: p, sources: sources() }),
            }
          : {})}
        {...(def?.detail ? { detail: def.detail({ doc: g, period, sources: sources() }) } : {})}
      >
        {(p, info) => (
          <Body
            g={g}
            period={p}
            maximized={info.maximized}
            hierarchy={hierarchy}
            hierarchyState={hierarchyState}
          />
        )}
      </GadgetCard>
    </PeriodCutContext.Provider>
  );
}

/** The gadget grid of a dashboard document (mockup `EMS.grid` + `EMS.gadget`). */
export function DashboardGrid({
  doc,
  now,
  onEdit,
  editDisabledReason,
}: {
  doc: DashboardDoc;
  now?: number;
  /** Card menu "Edit"; with `editDisabledReason` it is shown disabled with that reason. */
  onEdit?: (g: GadgetDoc) => void;
  editDisabledReason?: string;
}) {
  const h = useHierarchy();
  const layout = doc.layout;
  const cells = doc.gadgets.map((g) => g.cell ?? {});
  return (
    <>
      {/* The mockup shows no page title; the heading keeps the page named for assistive tech. */}
      <h1 className="sr-only">{doc.name}</h1>
      <GadgetGrid
        cols={layout?.cols ?? 3}
        rows={layout?.rows ?? 1}
        {...(layout?.gap != null ? { gap: layout.gap } : {})}
        {...(layout?.minRow ? { minRow: layout.minRow } : {})}
        cells={cells}
      >
        {doc.gadgets.map((g) => (
          <GadgetCell
            // Gadget ids repeat across documents (every system dashboard starts at g1). A key of the gadget id alone
            // let a card keep the previous dashboard's period for one render, which asked for the wrong data and
            // aborted that request in the next render (X3Q-P4-01).
            key={`${doc.id}/${g.id}`}
            g={g}
            hierarchy={h.data}
            hierarchyState={h.isPending ? 'pending' : h.isError ? 'error' : 'ready'}
            {...(now != null ? { now } : {})}
            {...(onEdit ? { onEdit } : {})}
            {...(editDisabledReason ? { editDisabledReason } : {})}
          />
        ))}
      </GadgetGrid>
    </>
  );
}

/** The server could not be reached or failed (network error, 5xx), as opposed to "this item does not exist". */
const isServerDown = (err: unknown): boolean =>
  err instanceof ApiError ? err.status >= 500 : err instanceof TypeError;

/** Shown instead of a dashboard that did not load. A down server is not "not found": it is retried (kiosk). */
export function DashboardLoadError({ error }: { error: unknown }) {
  if (isServerDown(error))
    return (
      <div className="placeholder" role="alert">
        <h1 className="ph-title">Cannot reach the server, retrying</h1>
        <p className="ph-sub">The dashboard will appear as soon as the server answers.</p>
      </div>
    );
  return (
    <div className="placeholder" role="alert">
      <h1 className="ph-title">Dashboard not found</h1>
      <p className="ph-sub">This dashboard could not be loaded.</p>
    </div>
  );
}

/** Loads a dashboard document from the library (`GET /library/items/:id`) and renders its grid. */
export function DashboardFrame({ docId, now }: { docId: string; now?: number }) {
  const q = useLibraryItem(docId);
  const doc = useMemo(() => {
    if (!q.data) return null;
    const r = safeParseDashboardDoc(q.data.doc);
    return r.success ? r.data : null;
  }, [q.data]);
  if (q.isError || (q.data && !doc)) return <DashboardLoadError error={q.error} />;
  if (!doc) return null;
  return <DashboardGrid doc={doc} {...(now != null ? { now } : {})} />;
}
