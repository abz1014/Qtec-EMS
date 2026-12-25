import { lazy, Suspense, useMemo } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { RotateCw } from 'lucide-react';
import { Button, Panel, Tabs } from '@/design';
import { ApiError } from '@/shared/api/client';
import {
  useDevice,
  useDeviceLatest,
  useDeviceTags,
  useDevices,
  useSiteSettings,
} from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy';
import { useLiveDevice, useLiveStatus } from '@/shared/live/useLive';
import { useMeterState } from '@/shared/live/useMeterState';
import { DeviceHeader, overallQuality } from './DeviceHeader';
import { deviceLimits } from './limits';
import { LogsTab } from './LogsTab';
import { mergeReadings } from './readings';
import { SetupTab } from './SetupTab';
import { VoltsAmpsTab } from './VoltsAmpsTab';

// the Energy & Demand tab pulls in the dashboard demand logic; load it only when the tab is opened
const EnergyTab = lazy(() => import('./EnergyTab').then((m) => ({ default: m.EnergyTab })));

const PqTab = lazy(() => import('./PqTab').then((m) => ({ default: m.PqTab })));

export const TAB_IDS = ['volts', 'pq', 'energy', 'logs', 'setup'] as const;
export type TabId = (typeof TAB_IDS)[number];

const parseTab = (v: string | null): TabId =>
  (TAB_IDS as readonly string[]).includes(v ?? '') ? (v as TabId) : 'volts';

export function DevicePage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const device = useDevice(id);
  const devices = useDevices();
  const latest = useDeviceLatest(id);
  const tags = useDeviceTags(id);
  const live = useLiveDevice(id);
  const status = useLiveStatus();
  const hierarchy = useHierarchy();
  const meterState = useMeterState(id);
  const retired = hierarchy.data?.retired.some((r) => r.id === id) ?? false;

  const readings = useMemo(
    () => mergeReadings(latest.data, live, tags.data),
    [latest.data, live, tags.data],
  );
  const site = useSiteSettings(hierarchy.data?.siteId).data;
  const limits = useMemo(() => deviceLimits(tags.data, site), [tags.data, site]);

  const notFound = device.error instanceof ApiError && device.error.status === 404;
  if (notFound) {
    return (
      <Panel className="mx-auto mt-16 max-w-xl" role="alert">
        <h1 className="text-xl font-semibold">Meter not found</h1>
        <p className="mt-2 text-sm">There is no meter with ID “{id}”. Pick one from Diagrams.</p>
      </Panel>
    );
  }

  // Newest good sample time doubles as "last seen" when the live store has nothing yet.
  const goodTimes = Object.values(readings)
    .filter((r) => r.quality === 0 && r.time)
    .map((r) => r.time as string)
    .sort();
  const lastSeen = goodTimes[goodTimes.length - 1] ?? null;
  const hasData = Object.values(readings).some((r) => r.time !== null);
  // one meter state for every page (overview + live); the readings-derived guess is only the fallback
  const shared = meterState;
  const online =
    shared?.online ??
    live?.online ??
    (lastSeen !== null && Date.now() - Date.parse(lastSeen) < 60_000);
  const loading = latest.isPending && !live;
  const failed = latest.isError && !hasData;
  const name = device.data?.name ?? id;

  const tab = parseTab(params.get('tab'));
  const setTab = (t: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (t === 'volts') n.delete('tab');
        else n.set('tab', t);
        return n;
      },
      { replace: false },
    );

  const common = { id, readings, limits, offline: !online };
  return (
    <div className="space-y-4">
      <DeviceHeader
        id={id}
        device={device.data}
        devices={devices.data}
        online={online}
        lastSeen={lastSeen}
        state={meterState ?? undefined}
        quality={overallQuality(readings, online)}
        retired={retired}
      />

      {loading ? (
        <p role="status" className="p-8 text-center">
          Loading readings…
        </p>
      ) : failed ? (
        <Panel className="mx-auto max-w-xl" role="alert">
          <h2 className="text-xl font-semibold">Can't load this meter's readings</h2>
          <p className="mt-2 text-sm">
            {latest.error?.message}.{' '}
            {status === 'live'
              ? 'Live updates are connected and will fill the panels as readings arrive.'
              : 'The live stream is also unavailable.'}
          </p>
          <Button className="mt-4" onClick={() => void latest.refetch()}>
            <RotateCw className="h-4 w-4" aria-hidden="true" /> Try again
          </Button>
        </Panel>
      ) : (
        <>
          {!hasData && (
            <Panel role="status">This meter has no stored readings in the last 3 days.</Panel>
          )}
          <Tabs
            aria-label="Device views"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'volts', label: 'Volts/Amps', content: <VoltsAmpsTab {...common} /> },
              {
                id: 'pq',
                label: 'Power Quality',
                content: (
                  <Suspense
                    fallback={
                      <p role="status" className="p-6 text-center text-sm">
                        Loading…
                      </p>
                    }
                  >
                    <PqTab {...common} />
                  </Suspense>
                ),
              },
              {
                id: 'energy',
                label: 'Energy & Demand',
                content: (
                  <Suspense
                    fallback={
                      <p role="status" className="p-6 text-center text-sm">
                        Loading…
                      </p>
                    }
                  >
                    <EnergyTab {...common} name={name} />
                  </Suspense>
                ),
              },
              { id: 'logs', label: 'Logs', content: <LogsTab id={id} /> },
              {
                id: 'setup',
                label: 'Setup (read-only)',
                content: (
                  <SetupTab
                    id={id}
                    device={device.data}
                    readings={readings}
                    retired={retired}
                    limits={limits}
                  />
                ),
              },
            ]}
          />
        </>
      )}
    </div>
  );
}
