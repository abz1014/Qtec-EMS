import { AlarmRulesPage } from '../alarms/AlarmRulesPage';
import { SetupFrame } from './SetupFrame';

/** Setup > Alarm rules in the v2 setup frame (X4.5b). */
export function AlarmRulesEntry() {
  return (
    <SetupFrame page="Alarm rules" size="wide">
      <AlarmRulesPage v2 />
    </SetupFrame>
  );
}
