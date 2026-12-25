import { ENERGY_HELD_TEXT } from '@qtech-ems/contracts';
import { ReportPortsService } from './report-ports.service';

describe('the alarm type in the Alarm Summary', () => {
  it('is one type for the held-reading alarm, whatever number is waiting', async () => {
    const row = (id: string, ruleName: string) => ({ id, kind: 'system', detail: { ruleName } });
    const args: unknown[] = Array.from({ length: 11 }, () => null);
    args[8] = {
      list: async () => ({
        items: [
          row('a', `${ENERGY_HELD_TEXT}: 1 waiting`),
          row('b', `${ENERGY_HELD_TEXT}: 30001 waiting`),
          row('c', 'High volts'),
        ],
        next: null,
      }),
    };
    const ports = new (
      ReportPortsService as unknown as new (...a: unknown[]) => ReportPortsService
    )(...args);
    const page = await ports.alarmPage(
      { siteId: 's1', from: new Date(0), to: new Date(1), after: null },
      new AbortController().signal,
    );
    expect(page.items.map((r) => r.type)).toEqual([
      ENERGY_HELD_TEXT,
      ENERGY_HELD_TEXT,
      'High volts',
    ]);
  });
});
