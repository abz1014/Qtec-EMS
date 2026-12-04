import { useEffect, useMemo } from 'react';
import {
  resolvePeriod,
  safeParseDashboardDoc,
  type DashboardDoc,
  type GadgetDoc,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { periodRangeText } from '@/design/gadget/periodText';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { useLibraryItem } from '@/shared/library/useLibrary';
import { getV2Gadget } from '../gadgets/registry';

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
): string {
  const r = period ? resolvePeriod(period, now) : null;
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

/** Dashboards drawn on the night plant backdrop instead of the sky (mockup `ctx.bg('night')`, page 05). */
export const DOC_BACKGROUND: Record<string, 'night'> = { 'sys-plant-energy-ranking': 'night' };

/** Sets the shell body backdrop (`#body[data-bg]`) while the dashboard is shown, then restores it. */
function useBodyBackground(bg: 'night' | undefined) {
  useEffect(() => {
    const el = document.getElementById('body');
    if (!bg || !el) return;
    const prev = el.dataset.bg;
    el.dataset.bg = bg;
    return () => {
      if (prev === undefined) delete el.dataset.bg;
      else el.dataset.bg = prev;
    };
  }, [bg]);
}

/** The gadget grid of a dashboard document (mockup `EMS.grid` + `EMS.gadget`). */
export function DashboardGrid({ doc, now }: { doc: DashboardDoc; now?: number }) {
  const h = useHierarchy();
  useBodyBackground(DOC_BACKGROUND[doc.id]);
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
        {doc.gadgets.map((g) => {
          const def = getV2Gadget(g.type);
          const sub = g.subtitle;
          return (
            <GadgetCard
              key={g.id}
              title={g.title}
              {...(g.badge ? { badge: g.badge } : {})}
              // a doc subtitle that already names the time zone must not get " (Pakistan Time)" appended again
              {...(sub?.includes('Pakistan Time') ? { subtitleTz: false } : {})}
              {...(sub
                ? {
                    subtitle: (range: string) =>
                      fillSubtitle(
                        sub,
                        g.period,
                        // a gadget without a period list has no card period: the range comes from its doc period
                        range || periodRangeText(g.period, now ?? Date.now()),
                        now ?? Date.now(),
                      ),
                  }
                : {})}
              periods={g.periods ?? []}
              {...((g.periods?.length ?? 0) > 0 ? { defaultPeriod: g.period } : {})}
              {...(g.trendId ? { trendId: g.trendId } : {})}
              {...(now != null ? { now } : {})}
              {...(def?.toCsv
                ? {
                    toCsv: (period: PeriodPreset | null) =>
                      def.toCsv!({
                        doc: g,
                        period,
                        sources: resolveGadgetSources(g.sources, h.data),
                      }),
                  }
                : {})}
              {...(def?.detail
                ? {
                    detail: def.detail({
                      doc: g,
                      period: g.period,
                      sources: resolveGadgetSources(g.sources, h.data),
                    }),
                  }
                : {})}
            >
              {(period, info) => (
                <Body
                  g={g}
                  period={period}
                  maximized={info.maximized}
                  hierarchy={h.data}
                  hierarchyState={h.isPending ? 'pending' : h.isError ? 'error' : 'ready'}
                />
              )}
            </GadgetCard>
          );
        })}
      </GadgetGrid>
    </>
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
  if (q.isError || (q.data && !doc))
    return (
      <div className="placeholder" role="alert">
        <h1 className="ph-title">Dashboard not found</h1>
        <p className="ph-sub">This dashboard could not be loaded.</p>
      </div>
    );
  if (!doc) return null;
  return <DashboardGrid doc={doc} {...(now != null ? { now } : {})} />;
}
