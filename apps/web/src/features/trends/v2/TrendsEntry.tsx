import { useLocation } from 'react-router-dom';
import { parseV2Route } from '@/app/shell/librarySpec';
import { V2Placeholder } from '@/app/shell/V2Page';
import { TrendScreen } from '../screen/TrendScreen';

/**
 * Trends tab body in the redesign shell: one screen (design D) for the ready-made questions, the new trend and the
 * saved ones.
 */
export function TrendsEntry() {
  const { pathname } = useLocation();
  return parseV2Route(pathname) ? <TrendScreen /> : <V2Placeholder />;
}
