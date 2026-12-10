import { SiteSettingsPage } from '../settings/SiteSettingsPage';
import { SetupFrame } from './SetupFrame';

/** Setup > Site settings in the v2 setup frame (X4.5a). */
export function SettingsEntry() {
  return (
    <SetupFrame page="Site settings" size="narrow">
      <SiteSettingsPage v2 />
    </SetupFrame>
  );
}
