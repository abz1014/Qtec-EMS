import { SetupFrame } from '../v2/SetupFrame';
import { SecurityPage } from './SecurityPage';

/** Setup > Security (B4.3b). The route is gated `security.manage` (administrators). */
export function SecurityEntry() {
  return (
    <SetupFrame page="Security" size="narrow">
      <SecurityPage />
    </SetupFrame>
  );
}
