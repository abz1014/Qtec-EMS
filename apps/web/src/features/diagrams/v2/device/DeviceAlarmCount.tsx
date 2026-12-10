import { Link } from 'react-router-dom';
import { useActiveAlarmsByDevice } from '@/features/alarms/v2/hooks';

/**
 * Active alarms of this meter (v1 header parity, X4.2g G1): a pill to the Active list, only while there is one.
 * The count is the AD-B3 count of `GET /topology` that Status Table and Communications use (active, or cleared and
 * not yet acknowledged; rule-document alarms included), never a count of `GET /alarms`.
 */
export function DeviceAlarmCount({ id }: { id: string }) {
  const count = useActiveAlarmsByDevice().data?.get(id) ?? 0;
  if (count === 0) return null;
  return (
    <Link
      to={`/alarms/active?source=${encodeURIComponent(id)}`}
      className="dg2-pill dv-alarms warn"
      data-testid="device-alarm-count"
    >
      {`${count} active alarm${count === 1 ? '' : 's'}`}
    </Link>
  );
}
