import { describe, expect, it } from 'vitest';
import type { EventItem } from '@qtech-ems/contracts';
import { eventsFromFeed } from '@/features/alarms/v2/events';
import { kindMeta } from './model';

/** `config_error` (a counter that is not being saved) is named and marked on both event lists. */
describe('config_error events', () => {
  it('Events page: label and warning severity', () => {
    expect(kindMeta('config_error')).toMatchObject({
      label: 'Configuration error',
      severity: 'warn',
    });
  });

  it('Alarms > System Events: category, fail mark, label and the message', () => {
    const e = { kind: 'config_error', time: '2026-12-02T10:00:00Z', deviceId: 'mtr-10' };
    const [plain, told] = eventsFromFeed([
      { ...e, detail: null },
      { ...e, detail: { message: 'An administrator must run the unit correction.' } },
    ] as unknown as EventItem[]);
    expect(plain).toMatchObject({
      cat: 'Configuration',
      dot: 'fail',
      text: 'Meter configuration error (mtr-10)',
    });
    expect(told!.text).toBe('An administrator must run the unit correction.');
  });
});
