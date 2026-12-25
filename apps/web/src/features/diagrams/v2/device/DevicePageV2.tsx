import { useMemo, useRef, type KeyboardEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import '@/design/gadget';
import { SldSymbol } from '@/design/icons';
import { useDevice, useDeviceLatest, useDeviceTags } from '@/shared/api/queries';
import { mergeReadings } from '@/features/diagrams/device/readings';
import { indexHierarchy, useHierarchy } from '@/shared/hierarchy';
import { fmtSiteDateTime } from '@/shared/lib/time';
import { useLiveDevice } from '@/shared/live/useLive';
import { HeldEnergyNote } from '@/shared/energyReview';
import { useMeterState } from '@/shared/live/useMeterState';
import { DeviceAlarmCount } from './DeviceAlarmCount';
import { useDeviceSettings } from './hooks';
import { sinceText } from '../meterlist/model';
import {
  EnergyDemandTab,
  LogsTab,
  PowerQualityTab,
  SetupTab,
  VoltsAmpsTab,
  type TabProps,
} from './tabs';
import '../shared.css';
import './device.css';

export const TAB_IDS = ['va', 'pq', 'ed', 'logs', 'setup'] as const;
export type TabId = (typeof TAB_IDS)[number];
const TAB_LABELS: Record<TabId, string> = {
  va: 'Volts / Amps',
  pq: 'Power Quality',
  ed: 'Energy & Demand',
  logs: 'Logs',
  setup: 'Setup',
};

const parseTab = (x: string | null): TabId =>
  (TAB_IDS as readonly string[]).includes(x ?? '') ? (x as TabId) : 'va';

function NotFound({ id }: { id: string }) {
  return (
    <div className="gadget dv">
      <h1 className="sr-only">{`Meter ${id}`}</h1>
      <div className="g-head">
        <div className="g-titles">
          <h2 className="g-title">Meter not found</h2>
        </div>
      </div>
      <div className="g-body dv-pad">
        <p>{`No active meter "${id}" in the hierarchy (it may be retired).`}</p>
        <Link className="btn-ghost" to="/diagrams/one-line">
          ← One-line Diagram
        </Link>
      </div>
    </div>
  );
}

/** Device page (mockup shot 14): header, five tabs, live values, the B3.5 metrics. */
export function DevicePageV2() {
  const { meterId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const h = useHierarchy();
  const device = useDevice(meterId);
  const latest = useDeviceLatest(meterId);
  const tagsQ = useDeviceTags(meterId);
  const live = useLiveDevice(meterId);
  const state = useMeterState(meterId);
  const settings = useDeviceSettings(meterId);
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

  const idx = useMemo(() => (h.data ? indexHierarchy(h.data) : null), [h.data]);
  const node = useMemo(
    () => h.data?.nodes.find((n) => n.kind === 'meter' && n.deviceId === meterId) ?? null,
    [h.data, meterId],
  );
  const retired = idx?.retiredDeviceIds.has(meterId) ?? false;
  const readings = useMemo(
    () => mergeReadings(latest.data, live, tagsQ.data),
    [latest.data, live, tagsQ.data],
  );

  // A meter that exists and is not retired but is not placed in the hierarchy (it is "Unassigned") still has a page:
  // Status Table, Communications and the alarm lists link to it (X4.2g, G4).
  const unassigned = !node && !retired && device.data?.enabled === true;
  if (h.isPending || (!node && device.isPending)) {
    return (
      <div className="gadget dv">
        <h1 className="sr-only">{`Meter ${meterId}`}</h1>
        <div className="dv-pad" role="status">
          Loading meter...
        </div>
      </div>
    );
  }
  if (retired || (!node && !unassigned)) return <NotFound id={meterId} />;

  const meterName = node?.name ?? device.data!.name;
  const isTotal = node?.isTotal ?? false;
  const parent = node?.parentId ? idx?.byId.get(node.parentId) : undefined;
  const area = !node
    ? 'Unassigned'
    : node.isTotal || !parent || parent.kind === 'site'
      ? 'Site'
      : parent.name;
  const online = state?.online ?? live?.online ?? false;
  const tab = parseTab(params.get('tab'));
  const setTab = (t: TabId) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (t === 'va') n.delete('tab');
        else n.set('tab', t);
        return n;
      },
      { replace: true },
    );
  const onKey = (e: KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    const next = TAB_IDS[(i + d + TAB_IDS.length) % TAB_IDS.length]!;
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  const common: TabProps = {
    id: meterId,
    name: meterName,
    readings,
    online,
    isTotal,
    tags: tagsQ.data ?? [],
    settings,
  };
  const lastSeen = state?.since ?? null;

  return (
    <div className="gadget dv">
      <h1 className="sr-only">{`Meter ${meterId}`}</h1>
      <div className="dv-head">
        <div>
          <nav className="dv-crumb" aria-label="Breadcrumb">
            <Link to="/diagrams/one-line">One-line Diagram</Link>
            <span>›</span>
            {node ? (
              <Link to="/diagrams/one-line" title="Show on the one-line diagram">
                {area}
              </Link>
            ) : (
              <span>{area}</span>
            )}
            <span>›</span>
            <b>{meterName}</b>
          </nav>
          <div className="dv-title">
            <SldSymbol name="meter" size={30} />
            <h2 className="g-title">{meterName}</h2>
            <span className={`dg2-pill ${online ? 'ok' : 'bad'}`}>
              {online ? 'Online' : 'Offline'}
            </span>
            <DeviceAlarmCount id={meterId} />
          </div>
        </div>
        <Link className="btn-ghost" to="/diagrams/one-line">
          ← Back to One-line Diagram
        </Link>
      </div>
      <div className="dv-tabs" role="tablist" aria-label="Device views">
        {TAB_IDS.map((t, i) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`dv-tab-${t}`}
            aria-selected={tab === t}
            aria-controls="dv-panel"
            tabIndex={tab === t ? 0 : -1}
            className="dv-tab"
            ref={(el) => {
              tabRefs.current[t] = el;
            }}
            onClick={() => setTab(t)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>
      <div
        className="dv-panel"
        role="tabpanel"
        tabIndex={0}
        id="dv-panel"
        aria-labelledby={`dv-tab-${tab}`}
      >
        {tab === 'ed' && <HeldEnergyNote deviceIds={[meterId]} />}
        {!online && tab !== 'logs' && tab !== 'setup' && (
          <div className="dv-banner" role="status">
            {lastSeen
              ? `Meter offline - last seen ${fmtSiteDateTime(Date.parse(lastSeen))} (${sinceText(Date.now() - Date.parse(lastSeen))} ago). Live values are not available.`
              : 'Meter has never connected. Live values are not available.'}
          </div>
        )}
        {tab === 'va' && <VoltsAmpsTab {...common} />}
        {tab === 'pq' && <PowerQualityTab {...common} />}
        {tab === 'ed' && <EnergyDemandTab {...common} />}
        {tab === 'logs' && <LogsTab id={meterId} />}
        {tab === 'setup' && <SetupTab {...common} area={area} device={device.data} />}
      </div>
    </div>
  );
}
