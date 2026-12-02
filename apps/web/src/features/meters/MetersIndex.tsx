import { Navigate } from 'react-router-dom';
import { useDevices } from '@/shared/api/queries';

/** /meters -> first configured meter. */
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
    <Navigate to={`/meters/${encodeURIComponent(first.id)}`} replace />
  ) : (
    <Navigate to="/" replace />
  );
}
