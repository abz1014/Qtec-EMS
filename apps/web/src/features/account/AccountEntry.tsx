import { SetupFrame } from '../setup/v2/SetupFrame';
import { AccountPage } from './AccountPage';

/** My account in the v2 frame (X4.5a). */
export function AccountEntry() {
  return (
    <SetupFrame page="My account" root="Account" rootTo={null}>
      <AccountPage />
    </SetupFrame>
  );
}
