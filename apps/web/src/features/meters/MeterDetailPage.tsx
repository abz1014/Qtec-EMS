import { useMemo } from 'react';
import { useParams } from 'react-router-dom';
import { RotateCw } from 'lucide-react';
import { ApiError } from '@/shared/api/client';
import { useDevice, useDeviceLatest, useDeviceTags, useDevices } from '@/shared/api/queries';
import { Card } from '@/shared/ui';
import { useLiveDevice, useLiveStatus } from '@/shared/live/useLive';
import { MeterHeader } from './MeterHeader';
import { CurrentPanel, EnergyPanel, FrequencyPanel, PowerPanel, VoltagePanel } from './LivePanels';
import { ReadingsTable } from './ReadingsTable';
import { TrendPanel } from './TrendPanel';
import { mergeReadings } from './model';

export function MeterDetailPage() {
  const { id = '' } = useParams();
  const device = useDevice(id);
  const devices = useDevices();
  const latest = useDeviceLatest(id);
  const tags = useDeviceTags(id);
  const live = useLiveDevice(id);
  const status = useLiveStatus();

  const readings = useMemo(
    () => mergeReadings(latest.data, live, tags.data),
    [latest.data, live, tags.data],
  );

  const notFound = device.error instanceof ApiError && device.error.status === 404;
  if (notFound) {
    return (
      <Card className="mx-auto mt-16 max-w-xl p-8" role="alert">
        <h1 className="font-display text-xl font-semibold">Meter not found</h1>
        <p className="mt-2 text-sm text-dim">
          There is no meter with ID “{id}”. Pick one from the overview.
        </p>
      </Card>
    );
  }

  // Newest good sample time doubles as "last seen" when the live store has nothing yet.
  const goodTimes = Object.values(readings)
    .filter((r) => r.quality === 0 && r.time)
    .map((r) => r.time as string)
    .sort();
  const lastSeen = goodTimes[goodTimes.length - 1] ?? null;
  const hasData = Object.values(readings).some((r) => r.time !== null);
  const online = live?.online ?? (lastSeen !== null && Date.now() - Date.parse(lastSeen) < 60_000);
  // Without any reading we cannot say "offline" meaningfully; the panels explain instead.
  const loading = latest.isPending && !live;
  const failed = latest.isError && !hasData;

  return (
    <div className="space-y-5">
      <MeterHeader
        id={id}
        device={device.data}
        devices={devices.data}
        online={online}
        lastSeen={lastSeen}
      />

      {loading ? (
        <p role="status" className="p-8 text-center text-dim">
          Loading readings…
        </p>
      ) : failed ? (
        <Card className="mx-auto max-w-xl p-8" role="alert">
          <h2 className="font-display text-xl font-semibold">Can't load this meter's readings</h2>
          <p className="mt-2 text-sm text-dim">
            {latest.error?.message}.{' '}
            {status === 'live'
              ? 'Live updates are connected and will fill the panels as readings arrive.'
              : 'The live stream is also unavailable.'}
          </p>
          <button
            type="button"
            onClick={() => void latest.refetch()}
            className="mt-4 inline-flex items-center gap-2 rounded-full border border-line/50 px-3 py-1.5 text-sm hover:bg-raised/60"
          >
            <RotateCw className="h-4 w-4" aria-hidden="true" /> Try again
          </button>
        </Card>
      ) : (
        <>
          {!hasData && (
            <Card className="p-5 text-sm text-dim" role="status">
              This meter has no stored readings in the last 3 days.
            </Card>
          )}
          <div className="grid gap-5 xl:grid-cols-3">
            <PowerPanel r={readings} offline={!online} />
            <FrequencyPanel r={readings} offline={!online} />
          </div>
          <TrendPanel deviceId={id} />
          <div className="grid gap-5 lg:grid-cols-2">
            <VoltagePanel r={readings} offline={!online} />
            <CurrentPanel r={readings} offline={!online} />
          </div>
          <EnergyPanel r={readings} offline={!online} />
          <ReadingsTable readings={readings} />
        </>
      )}
    </div>
  );
}
