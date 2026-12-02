import { useParams } from 'react-router-dom';
import { Card } from '@/shared/ui';

/** TODO(meters worker): meter detail - live tiles for every tag, phase breakdown, trends (api.trend). */
export function MeterDetailPage() {
  const { id = '' } = useParams();
  return (
    <Card className="p-8">
      <h1 className="font-display text-2xl font-semibold">Meter {id}</h1>
      <p className="mt-2 text-dim">
        TODO: meter detail screen. Use useLiveDevice(id), useDeviceLatest(id) and api.trend().
      </p>
    </Card>
  );
}
