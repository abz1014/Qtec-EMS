import { useCallback, useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { AlarmViewDocSchema } from '@qtech-ems/contracts';
import { OPEN_SAVE_VIEW } from '@/app/shell/library/actions';
import { parseV2Route } from '@/app/shell/librarySpec';
import { GadgetCard } from '@/design/gadget';
import { ApiError } from '@/shared/api/client';
import { useHierarchy } from '@/shared/hierarchy';
import { useLibraryItem } from '@/shared/library/useLibrary';
import { AlarmListPage } from '../AlarmListPage';
import '../alarmsV2.css';
import { docToState, pageOfView } from './api';

/**
 * `/alarms/views/:id`: a stored alarm view (library kind `alarm_view`) opened on its list page with the filter it
 * was saved with. The filter is applied as stored; whatever cannot be applied is named in a note.
 */
export function ViewEntry() {
  const { pathname, state: navState } = useLocation();
  const id = parseV2Route(pathname)?.item ?? null;
  const item = useLibraryItem(id);
  const hier = useHierarchy();
  const rows = useRef<{ headers: string[]; rows: string[][] }>({ headers: [], rows: [] });
  const onRows = useCallback((headers: string[], r: string[][]) => {
    rows.current = { headers, rows: r };
  }, []);
  const name = item.data?.name ?? 'Alarm view';
  const msg = (text: string, alert = false) => (
    <>
      <h1 className="sr-only">{name}</h1>
      <div className={alert ? 'g-error' : 'alarms-empty'} role={alert ? 'alert' : 'status'}>
        {text}
      </div>
    </>
  );
  // "New view" of the library on a view that cannot be shown: there is no Save view here, so go to Active.
  const asked = Boolean((navState as Record<string, unknown> | null)?.[OPEN_SAVE_VIEW]);
  const cannot = (text: string, alert = false) =>
    asked ? <Navigate to="/alarms/active" replace state={navState} /> : msg(text, alert);
  if (item.isLoading) return msg('Loading view...');
  if (item.error instanceof ApiError && item.error.status === 404)
    return cannot('This saved view no longer exists. It may have been deleted.');
  if (item.isError || !item.data) return cannot('This saved view could not be loaded.', true);
  const parsed =
    item.data.kind === 'alarm_view' ? AlarmViewDocSchema.safeParse(item.data.doc) : null;
  if (!parsed?.success) return cannot('This item is not a valid saved alarm view.', true);
  const doc = parsed.data;
  const page = pageOfView(doc.view);
  if (!page) return cannot(`The "${doc.view}" view type cannot be shown on this screen.`, true);
  const hasSources = doc.deviceIds.length > 0 || doc.nodeId !== null;
  // The sources are checked against the hierarchy before the list loads, so the list never shows too much.
  if (hasSources && hier.isLoading) return msg('Loading view...');
  if (hasSources && (hier.isError || !hier.data))
    return cannot('The meters of this view could not be checked, so it is not shown.', true);
  const state = docToState(doc, hier.data);
  return (
    <>
      <h1 className="sr-only">{name}</h1>
      <GadgetCard
        key={item.data.id}
        title={name}
        subtitle={`Saved view - ${page.title}`}
        trendId="site-voltage"
        toCsv={() => ({
          filename: `${page.csvId}-alarms`,
          headers: rows.current.headers,
          rows: rows.current.rows,
        })}
      >
        {() => (
          <AlarmListPage
            page={page}
            onRows={onRows}
            initial={{ toolbar: state.toolbar, sourceIds: state.sourceIds }}
            notes={state.notes}
          />
        )}
      </GadgetCard>
    </>
  );
}
