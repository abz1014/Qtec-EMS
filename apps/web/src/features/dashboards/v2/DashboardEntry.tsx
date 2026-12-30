import { useLocation } from 'react-router-dom';
import { parseV2Route } from '@/app/shell/librarySpec';
import { V2Placeholder } from '@/app/shell/V2Page';
import { dashboardDocId } from './frame/DashboardFrame';
import { DashboardPage } from './page/DashboardPage';

/**
 * Dashboards tab body in the redesign shell (owner: D5). System documents are `sys-<folder>-<item>`;
 * stored ones are `/dashboards/my/<id>`.
 */
export function DashboardEntry() {
  const { pathname } = useLocation();
  const route = parseV2Route(pathname);
  if (!route?.folder || !route.item) return <V2Placeholder />;
  const docId = dashboardDocId(route.folder, route.item);
  // one page per dashboard: a draft, an open form or an error never crosses to another one
  return <DashboardPage key={docId} docId={docId} />;
}
