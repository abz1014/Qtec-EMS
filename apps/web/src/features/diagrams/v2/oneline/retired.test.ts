import type { AlarmDto } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import { indexHierarchy } from '@/shared/hierarchy';
import { sortVoltageAlarms, withoutRetired } from './model';
import { tree } from './testTree';

const alarm = (id: string, deviceId: string | null): AlarmDto =>
  ({
    id,
    kind: 'voltage_ln',
    deviceId,
    startedAt: `2026-12-0${id}T00:00:00Z`,
    priority: 'high',
    state: 'cleared',
    detail: {},
  }) as unknown as AlarmDto;

describe('retired meters in the voltage alarm list', () => {
  it('drops alarms of a retired device (history included), keeps the rest and site alarms', () => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'm1', parent: 'site', kind: 'meter' },
      { id: 'm2', parent: 'site', kind: 'meter', retired: true },
    ]);
    const retired = indexHierarchy(h).retiredDeviceIds;
    expect([...retired]).toEqual(['d-m2']);
    const list = sortVoltageAlarms(
      withoutRetired([alarm('1', 'd-m1'), alarm('2', 'd-m2'), alarm('3', null)], retired),
    );
    expect(list.map((a) => a.id)).toEqual(['3', '1']);
  });
});
