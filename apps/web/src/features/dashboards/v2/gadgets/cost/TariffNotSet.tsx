import { Link } from 'react-router-dom';
import { PreviewBadge } from '@/design/gadget';
import { useCan } from '@/app/auth/AuthProvider';

/**
 * The cost gadgets' state while no tariff rates are set (R8 owner decision): the gadget keeps its layout, draws
 * fixed sample values, and says so. The link to Setup shows only to users who may change settings; everyone
 * else reads plain text. The Preview badge is drawn here only when the card header has none.
 */
export function TariffNotSet({ withBadge }: { withBadge: boolean }) {
  const canSetup = useCan('settings.write');
  return (
    <p className="en-note" data-testid="tariff-not-set">
      {withBadge && <PreviewBadge>Preview — needs tariff setup</PreviewBadge>}{' '}
      {canSetup ? (
        <Link to="/setup/tariff">Set tariff rates in Setup</Link>
      ) : (
        'Set tariff rates in Setup'
      )}
      <span> · sample values shown</span>
    </p>
  );
}
