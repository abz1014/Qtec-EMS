import { useCallback, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { parseV2Route, titleOfRoute } from '@/app/shell/librarySpec';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { AlarmListPage } from './AlarmListPage';
import { EventsView } from './EventsView';
import { pageFromPath } from './model';
import './alarmsV2.css';

/**
 * The Alarms tab (shots 17 and the four `x-` captures): one gadget card holding the page of the route.
 * The card's menu exports the rows the page reports through `onRows`.
 */
export function AlarmsPage() {
  const { pathname } = useLocation();
  const page = pageFromPath(pathname);
  const route = parseV2Route(pathname);
  const pageName = route ? titleOfRoute(route) : page.title;
  const rows = useRef<{ headers: string[]; rows: string[][] }>({ headers: [], rows: [] });
  const onRows = useCallback((headers: string[], r: string[][]) => {
    rows.current = { headers, rows: r };
  }, []);
  return (
    <>
      {/* The visible title is the card's; this heading names the page like the library item does. */}
      <h1 className="sr-only">{pageName}</h1>
      <GadgetGrid cols={1} rows={1} cells={[{}]}>
        <GadgetCard
          key={page.id}
          title={page.title}
          subtitle="Alarm log"
          trendId="site-voltage"
          toCsv={() => ({
            filename: `${page.csvId}-alarms`,
            headers: rows.current.headers,
            rows: rows.current.rows,
          })}
        >
          {() =>
            page.id === 'events' ? (
              <EventsView onRows={onRows} />
            ) : (
              <AlarmListPage page={page} onRows={onRows} />
            )
          }
        </GadgetCard>
      </GadgetGrid>
    </>
  );
}
