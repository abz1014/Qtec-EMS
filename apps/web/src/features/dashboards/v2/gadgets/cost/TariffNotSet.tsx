import { Link } from 'react-router-dom';
import { useCan } from '@/app/auth/AuthProvider';

/**
 * The cost gadgets' state while no tariff rates are set (R8 owner decision): fixed sample values and a one-line
 * hint over the strip above the plot. The link to Setup shows only to users who may change settings; everyone
 * else reads plain text. The Preview badge itself is drawn by the card header (see `TariffBadgeProbe`).
 */
export function TariffNotSet() {
  const canSetup = useCan('settings.write');
  return (
    <p className="en-note en-hint" data-testid="tariff-not-set">
      {canSetup ? (
        <Link to="/setup/tariff">Set tariff rates in Setup</Link>
      ) : (
        'Set tariff rates in Setup'
      )}
    </p>
  );
}
