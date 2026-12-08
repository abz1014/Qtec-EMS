import { useLocation } from 'react-router-dom';
import { parseV2Route, titleOfRoute } from '@/app/shell/librarySpec';
import { GadgetCard } from '@/design/gadget';
import { IncidentDetail } from './IncidentDetail';
import { IncidentList } from './IncidentList';
import '../alarmsV2.css';
import './incidents.css';

/** Incidents of the Alarm library: the list at `/alarms/incidents`, one incident's timeline at `/alarms/incidents/:id`. */
export function IncidentsEntry() {
  const { pathname } = useLocation();
  const route = parseV2Route(pathname);
  const detailId = route?.folder === 'incidents' ? route.item : null;
  return (
    <>
      <h1 className="sr-only">{route ? titleOfRoute(route) : 'Incidents'}</h1>
      <GadgetCard
        key={detailId ?? 'list'}
        title={detailId ? 'Incident' : 'Incidents'}
        subtitle={detailId ? 'Alarms of one incident' : 'Alarms the engine grouped'}
        trendId="site-voltage"
      >
        {() => (detailId ? <IncidentDetail id={detailId} /> : <IncidentList />)}
      </GadgetCard>
    </>
  );
}
