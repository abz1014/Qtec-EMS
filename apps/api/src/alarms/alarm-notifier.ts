import { Injectable } from '@nestjs/common';
import type { AlarmPriorityV2, AlarmV2Dto, IncidentDto } from '@qtech-ems/contracts';

/** Pick-ups at or above this priority are handed to the notifier (a setting arrives with the e-mail work, B6). */
export const NOTIFY_MIN_PRIORITY: AlarmPriorityV2 = 'high';

/**
 * Notification hook (plan rev 3 section 4.1.4). Called by the engine host on pick-up (priority at or above
 * `NOTIFY_MIN_PRIORITY`) and when an incident opens. The default does nothing; e-mail is B6 (Q4). Never throws
 * into the host (errors are caught and logged there).
 */
export abstract class AlarmNotifier {
  abstract onPickup(alarm: AlarmV2Dto): void | Promise<void>;
  abstract onIncidentOpen(incident: IncidentDto): void | Promise<void>;
}

@Injectable()
export class NoopAlarmNotifier extends AlarmNotifier {
  onPickup(): void {}
  onIncidentOpen(): void {}
}
