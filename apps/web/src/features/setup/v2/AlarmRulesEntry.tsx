import { AlarmRulesPage } from '../alarms/AlarmRulesPage';
import { SetupLayout } from '../SetupLayout';

/**
 * Setup > Alarm rules. A stub until X4.5b: the existing page inside the legacy `SetupLayout` (sub-navigation),
 * so the page looks and behaves as before.
 */
export function AlarmRulesEntry() {
  return (
    <SetupLayout>
      <AlarmRulesPage />
    </SetupLayout>
  );
}
