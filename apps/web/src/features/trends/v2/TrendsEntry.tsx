import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { parseV2Route } from '@/app/shell/librarySpec';
import { V2Placeholder } from '@/app/shell/V2Page';
import { SavedTrendEntry } from './saved/SavedTrendEntry';
import { Explorer } from '../explorer/Explorer';
import { systemTrend } from './systemTrends';
import { TrendViewer } from './TrendViewer';
import './trends.css';

/** The mockup shows no page title (the card title is the visible one); the h1 names the page for assistive tech. */
function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h1 className="sr-only">{title}</h1>
      {children}
    </>
  );
}

/** Routes the explorer answers; the h1 names the page for assistive tech (the visible title is the chart card's). */
const EXPLORER_TITLES: Readonly<Record<string, string>> = {
  new: 'New trend',
  'site-load': 'Site Load',
  'demand-mdi': 'Demand vs MDI',
  'energy-meter': 'Energy by Meter',
};

/**
 * Trends tab body in the redesign shell (T-1): the explorer (meter tree, presets, parameters, chart) answers the new
 * trend, Site Load, Demand vs MDI and Energy by Meter routes. Site Voltages L-N, Current per Phase and PF & Reactive
 * keep their one-trend viewer, so old links and alarm windows (`?from&to&mark`) open as before.
 */
export function TrendsEntry() {
  const { pathname } = useLocation();
  const route = parseV2Route(pathname);
  const id = route?.id;
  if (route?.folder === 'my') return <SavedTrendEntry />;
  // One element type at one position for every explorer route: a change of preset moves between these routes
  // without remounting the page, so nothing the user is looking at resets.
  if (id && Object.hasOwn(EXPLORER_TITLES, id))
    return (
      <Page title={EXPLORER_TITLES[id]!}>
        <Explorer />
      </Page>
    );
  const def = id ? systemTrend(id) : undefined;
  return def ? (
    <Page title={def.title}>
      <TrendViewer key={def.id} def={def} />
    </Page>
  ) : (
    <V2Placeholder />
  );
}
