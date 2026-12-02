import { Navigate } from 'react-router-dom';
import { useDevices } from '@/shared/api/queries';

/** /diagrams -> first configured meter. */
export function MetersIndex() {
  const { data, isPending } = useDevices();
  if (isPending)
    return (
      <p role="status" className="p-8 text-dim">
        Loading meters…
      </p>
    );
  const first = data?.[0];
  return first ? (
    <Navigate to={`/diagrams/devices/${encodeURIComponent(first.id)}`} replace />
  ) : (
    <Navigate to="/dashboards" replace />
  );
}
