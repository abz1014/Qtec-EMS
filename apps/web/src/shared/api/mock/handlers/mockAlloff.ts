import type { AlarmDto } from '@qtech-ems/contracts';
import type { AlarmV2Dto } from '@/features/alarms/v2/contract';
import * as engine from '../engine';
import { getMockupData } from '../fixtures/mockup/demo-data';
import { isFixtureMode } from '../fixtureMode';
import type { AlarmsV2Source } from './alarms';
import { v2Defaults } from './alarms';

/** sessionStorage key: `?mockAlloff=1` simulates `emssim alloff` (five meters stop answering together). */
export const ALLOFF_KEY = 'ems.mock.alloff';
export const ALLOFF_METERS = 5;

function flagged(): boolean {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('mockAlloff');
    if (q === '1') sessionStorage.setItem(ALLOFF_KEY, '1');
    if (q === '0') sessionStorage.removeItem(ALLOFF_KEY);
    return sessionStorage.getItem(ALLOFF_KEY) === '1';
  } catch {
    return false;
  }
}

let startedAt: number | null = null;

/** The five communication-loss alarms of an all-off, meter-agnostic: the first five meters the mock knows. */
function alloffAlarms(): AlarmV2Dto[] {
  startedAt ??= Math.floor(Date.now() / 60_000) * 60_000 - 15 * 60_000;
  const devices = isFixtureMode()
    ? getMockupData()
        .meters()
        .filter((m) => !m.isTotal)
        .map((m) => ({ id: m.id, name: m.name, area: m.area }))
    : engine.snapshot().devices.map((d) => ({ id: d.id, name: d.id, area: null as string | null }));
  return devices.slice(0, ALLOFF_METERS).map((d, k) => {
    const at = new Date(startedAt! + k * 2_000).toISOString();
    const w5: AlarmDto = {
      id: `alloff-${k + 1}`,
      siteId: 'site1',
      ruleId: 'sys.comm_lost',
      kind: 'comm_loss',
      deviceId: d.id,
      priority: 'high',
      state: 'active',
      startedAt: at,
      clearedAt: null,
      peakValue: null,
      lastValue: null,
      threshold: null,
      unit: '',
      tagKey: null,
      direction: 'lost',
      detail: { message: 'No response from meter (timeout)' },
      acknowledgedAt: null,
      acknowledgedBy: null,
      ackNote: null,
    };
    return v2Defaults(w5, {
      deviceName: d.name,
      nodePath: d.area ? `Site / ${d.area} / ${d.name}` : null,
    });
  });
}

/** With `?mockAlloff=1` the source also holds the all-off alarms; otherwise it is returned unchanged. */
export function withAlloff(source: AlarmsV2Source): AlarmsV2Source {
  return {
    ...source,
    alarms: () => (flagged() ? [...source.alarms(), ...alloffAlarms()] : source.alarms()),
  };
}
