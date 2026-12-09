import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyState, Skeleton } from '@/design';
import { GadgetCard } from '@/design/gadget';
import { useAlarmStore } from '@/shared/alarms';
import { useLiveStore } from '@/shared/live/store';
import { useActiveSite } from '@/shared/site';
import { useTopology } from './api';
import { CommsDiagram, StatusIcon } from './CommsDiagram';
import { CommsTree } from './CommsTree';
import { SystemHealthPanel } from './health/SystemHealthPanel';
import {
  TYPE_DASH,
  TYPE_LABEL,
  alarmDeltas,
  buildCommsModel,
  rememberLastSeen,
  type CommsModel,
} from './model';
import './comms.css';

const NARROW = '(max-width: 767.98px)';

/** True under 768 px: the diagram gives way to the tree. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia(NARROW).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(NARROW);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/**
 * Ids the live stream reports offline, as one string so a value tick does not rebuild the model. Empty unless
 * the stream is connected: while it is down or reconnecting its flags are stale and are ignored.
 */
function useOfflineSignature(): string {
  return useLiveStore((s) =>
    s.status !== 'live'
      ? ''
      : Object.entries(s.devices)
          .filter(([, d]) => !d.online)
          .map(([id]) => id)
          .sort()
          .join('\n'),
  );
}

function Legend({ model }: { model: CommsModel }) {
  return (
    <div className="dg-legend cm-legend" data-testid="comms-legend">
      <ul aria-label="Legend">
        <li>
          <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden="true">
            <StatusIcon cx={8} cy={8} kind="ok" />
          </svg>
          Online
        </li>
        <li>
          <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden="true">
            <StatusIcon cx={8} cy={8} kind="warn" />
          </svg>
          Attention (alarm, bad data or some meters offline)
        </li>
        <li>
          <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden="true">
            <StatusIcon cx={8} cy={8} kind="bad" />
          </svg>
          Offline (hatched)
        </li>
        {model.types.map((t) => (
          <li key={t}>
            <svg width={34} height={10} viewBox="0 0 34 10" aria-hidden="true">
              <path
                className="dg-link ok"
                d="M1 5H33"
                strokeDasharray={TYPE_DASH[t] || undefined}
              />
            </svg>
            {TYPE_LABEL[t]}
          </li>
        ))}
      </ul>
      {model.source === 'devices' && (
        <p className="cm-note" data-testid="comms-note">
          The collector does not report connection types yet, so meters are grouped by their
          connection id.
        </p>
      )}
    </div>
  );
}

/** Body of /diagrams/comms (mockup shot 12): the layered diagram, or the tree on narrow screens. */
export function CommsPage() {
  const navigate = useNavigate();
  const { siteId } = useActiveSite();
  const q = useTopology(siteId);
  const offline = useOfflineSignature();
  const narrow = useNarrow();
  // Alarm frames from the SSE store move the meters' alarm counts between topology polls.
  const ticks = useAlarmStore((s) => s.ticks);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  // Last good reading time per meter seen on earlier polls: the API drops it once every latest row is bad.
  const seen = useRef(new Map<string, number>());
  const model = useMemo(() => {
    if (!q.data) return null;
    rememberLastSeen(q.data, seen.current);
    return buildCommsModel(
      q.data,
      new Map(offline ? offline.split('\n').map((id) => [id, false] as const) : []),
      now,
      seen.current,
      alarmDeltas(ticks, q.dataUpdatedAt),
    );
  }, [q.data, q.dataUpdatedAt, offline, now, ticks]);
  const open = (id: string) => navigate(`/diagrams/device/${encodeURIComponent(id)}`);

  return (
    <>
      <h1 className="sr-only">Communications</h1>
      <div
        className="ems-grid cm-grid"
        style={{
          gridTemplateColumns: 'repeat(1, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(1, minmax(300px, 1fr))',
        }}
      >
        <div className="ems-cell">
          <GadgetCard
            title="Communications"
            subtitle={'Diagram server → collector → connections → meters'}
            trendId="site-load"
            toCsv={() => ({
              filename: 'communications',
              headers: ['Connection', 'Type', 'Meter', 'Unit', 'Status', 'Alarms', 'Last seen'],
              rows: (model?.connections ?? []).flatMap((c) =>
                c.devices.map((d) => [
                  c.id,
                  c.typeLabel,
                  d.name,
                  d.unitId,
                  d.status === 'offline' ? 'Offline' : 'Online',
                  d.activeAlarms,
                  d.lastSeen ? new Date(d.lastSeen).toISOString() : '',
                ]),
              ),
            })}
          >
            {() => {
              if (q.isLoading) return <Skeleton height={240} />;
              if (q.isError || !model)
                return (
                  <EmptyState
                    title="The communications status could not be loaded"
                    description="Check the connection and try again."
                    action={
                      <button type="button" onClick={() => void q.refetch()}>
                        Retry
                      </button>
                    }
                  />
                );
              if (model.connections.length === 0)
                return (
                  <div className="cm-empty" data-testid="comms-empty">
                    No meters are configured yet. Add meters in Setup and they appear here.
                  </div>
                );
              return (
                <div className="dg-comms-body">
                  <div className="dg-comms">
                    {narrow ? (
                      <CommsTree model={model} onOpen={open} />
                    ) : (
                      <CommsDiagram model={model} onOpen={open} />
                    )}
                  </div>
                  <Legend model={model} />
                </div>
              );
            }}
          </GadgetCard>
        </div>
      </div>
      {model && <SystemHealthPanel comms={model} />}
    </>
  );
}
