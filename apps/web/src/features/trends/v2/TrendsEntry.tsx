import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { parseV2Route } from '@/app/shell/librarySpec';
import { V2Placeholder } from '@/app/shell/V2Page';
import { EnergyByMeter } from './EnergyByMeter';
import { systemTrend } from './systemTrends';
import { TrendBuilder } from './TrendBuilder';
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

/** Trends tab body in the redesign shell (T1): the five system line trends, Energy by Meter and the new-trend builder. */
export function TrendsEntry() {
  const { pathname } = useLocation();
  const id = parseV2Route(pathname)?.id;
  if (id === 'new')
    return (
      <Page title="New trend">
        <TrendBuilder key="new" />
      </Page>
    );
  if (id === 'energy-meter')
    return (
      <Page title="Energy by Meter">
        <EnergyByMeter key="energy-meter" />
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
