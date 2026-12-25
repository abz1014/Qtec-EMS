import { SiteSettingsPage } from '../settings/SiteSettingsPage';
import { SetupFrame } from './SetupFrame';

/** Setup > Limits and targets in the v2 setup frame (X4.5a). */
export function SettingsEntry() {
  return (
    <SetupFrame page="Limits and targets" size="narrow">
      <SiteSettingsPage v2 />
    </SetupFrame>
  );
}
