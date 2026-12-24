/**
 * The Trends screen (design D): one sentence of controls, a full-width chart and four headline numbers. All state is
 * the `View` of view.ts, kept in the URL; `TrendChart` draws any view it is given, so other screens can reuse it.
 */
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { TrendDocSchema } from '@qtech-ems/contracts';
import { parseV2Route } from '@/app/shell/librarySpec';
import { ApiError } from '@/shared/api/client';
import { usePeriodCut, useSiteSettings, useTodayLabel } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { useLibraryItem } from '@/shared/library/useLibrary';
import { plantOf } from './plant';
import type { Editing } from './SaveForm';
import { TrendChart } from './TrendChart';
import {
  docToView,
  hasViewParams,
  isRouteQuestion,
  parseView,
  ROUTES,
  routeIdOf,
  viewSearch,
  type View,
} from './view';
import './screen.css';

export function TrendScreen() {
  const { pathname, search } = useLocation();
  const nav = useNavigate();
  const route = parseV2Route(pathname);
  const myId = route?.folder === 'my' ? route.item : null;
  const routeId = routeIdOf(pathname);
  const urlView = useMemo(() => parseView(pathname, search), [pathname, search]);
  const h = useHierarchy();
  const rootId = useMemo(() => plantOf(h.data).rootId, [h.data]);

  const docId = myId ?? urlView.doc;
  const item = useLibraryItem(docId);
  const stored = item.data?.kind === 'trend' ? item.data : null;
  const parsed = useMemo(() => (stored ? TrendDocSchema.safeParse(stored.doc) : null), [stored]);
  // The URL wins; a saved trend opened by its link alone is shown as it was saved.
  const fromDoc = docId !== null && !hasViewParams(search);
  const opened = useMemo(
    () => (fromDoc && parsed?.success ? docToView(parsed.data, rootId, docId!) : null),
    [fromDoc, parsed, rootId, docId],
  );
  const view: View | null = fromDoc ? (opened?.view ?? null) : urlView;

  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => setSaved(null), [pathname, search]);

  const title = docId ? (stored?.name ?? 'Saved trend') : ROUTES[routeId]!.title;
  const editing: Editing | null = stored
    ? {
        id: stored.id,
        name: stored.name,
        revision: stored.revision,
        scope: stored.scope === 'shared' ? 'shared' : 'private',
      }
    : null;

  const change = (patch: Partial<View>) => {
    if (!view) return;
    const next: View = { ...view, ...patch, notes: [] };
    // A ready-made route keeps its address while the question is still its own.
    const to = !myId && !next.doc && isRouteQuestion(next, routeId) ? routeId : 'new';
    const keep = new URLSearchParams(
      [...new URLSearchParams(search)].filter(([k]) => k === 'ui' || k === 'fixture'),
    );
    const q = viewSearch(next, to, keep).toString();
    nav({ pathname: `/trends/${to}`, search: q ? `?${q}` : '' });
  };

  const h1 = <h1 className="sr-only">{title}</h1>;
  const message = (text: string, alert = false) => (
    <>
      {h1}
      <div className="ts-card">
        <div className="ts-empty" role={alert ? 'alert' : 'status'}>
          {text}
        </div>
      </div>
    </>
  );

  if (myId) {
    if (item.isLoading) return message('Loading trend...');
    if (item.error instanceof ApiError && item.error.status === 404)
      return message('This saved trend no longer exists. It may have been deleted.');
    if (item.isError || !item.data) return message('This saved trend could not be loaded.', true);
    if (!parsed?.success) return message('This item is not a valid saved trend.', true);
  }
  if (h.isError) return message('Trend data could not be loaded.', true);
  if (!view || !h.data) return message('Loading trend...');

  return (
    <>
      {h1}
      <Chart
        view={view}
        notes={[
          ...(opened?.notes ?? []),
          ...(!myId && urlView.doc && item.isError ? ['The saved trend could not be loaded.'] : []),
        ]}
        routeId={myId ? 'saved' : routeId}
        editing={editing}
        savedMessage={saved}
        onSaved={setSaved}
        onChange={change}
      />
    </>
  );
}

/** Supplies the site's own settings and calendar to the chart. */
function Chart(props: {
  view: View;
  notes: string[];
  routeId: string;
  editing: Editing | null;
  savedMessage: string | null;
  onSaved: (m: string) => void;
  onChange: (patch: Partial<View>) => void;
}) {
  const h = useHierarchy();
  const settings = useSiteSettings(props.view.q === 'demand' ? h.data?.siteId : undefined);
  const cut = usePeriodCut();
  const todayText = useTodayLabel();
  return (
    <TrendChart
      {...props}
      hierarchy={h.data!}
      contractMdi={settings.data?.contractMdiKw ?? null}
      cut={cut}
      todayText={todayText}
    />
  );
}
