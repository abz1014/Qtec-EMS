import { useLocation } from 'react-router-dom';
import { parseV2Route } from '@/app/shell/librarySpec';
import { AlarmsPage } from './AlarmsPage';
import { IncidentsEntry } from './incidents/IncidentsEntry';
import { ViewEntry } from './views/ViewEntry';

/** Entry of the Alarms tab in the redesign (L1): Active, Unacknowledged, History, By Priority, System Events. */
export function AlarmsEntry() {
  const { pathname } = useLocation();
  const route = parseV2Route(pathname);
  if (route?.id === 'incidents' || route?.folder === 'incidents') return <IncidentsEntry />;
  if (route?.folder === 'views') return <ViewEntry />;
  return <AlarmsPage />;
}
