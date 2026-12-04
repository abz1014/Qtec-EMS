import { useLocation } from 'react-router-dom';
import { parseV2Route } from '@/app/shell/librarySpec';
import { V2Placeholder } from '@/app/shell/V2Page';
import { DashboardFrame, dashboardDocId } from './frame/DashboardFrame';

/**
 * Dashboards tab body in the redesign shell. Scaffold (X2.0) renders the frame on the stored or system
 * document; owner afterwards: D5. System documents are `sys-<folder>-<item>`.
 */
export function DashboardEntry() {
  const { pathname } = useLocation();
  const route = parseV2Route(pathname);
  if (!route?.folder || !route.item) return <V2Placeholder />;
  return <DashboardFrame docId={dashboardDocId(route.folder, route.item)} />;
}
