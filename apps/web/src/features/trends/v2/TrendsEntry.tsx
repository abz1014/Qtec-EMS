import { useLocation } from 'react-router-dom';
import { parseV2Route } from '@/app/shell/librarySpec';
import { V2Placeholder } from '@/app/shell/V2Page';
import { EnergyByMeter } from './EnergyByMeter';
import { systemTrend } from './systemTrends';
import { TrendBuilder } from './TrendBuilder';
import { TrendViewer } from './TrendViewer';
import './trends.css';

/** Trends tab body in the redesign shell (T1): the six system trends and the new-trend builder. */
export function TrendsEntry() {
  const { pathname } = useLocation();
  const id = parseV2Route(pathname)?.id;
  if (id === 'new') return <TrendBuilder key="new" />;
  if (id === 'energy-meter') return <EnergyByMeter key="energy-meter" />;
  const def = id ? systemTrend(id) : undefined;
  return def ? <TrendViewer key={def.id} def={def} /> : <V2Placeholder />;
}
