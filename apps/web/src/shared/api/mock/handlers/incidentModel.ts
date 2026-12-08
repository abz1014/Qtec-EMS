import type { IncidentDetailDto } from '@qtech-ems/contracts';
import type { AlarmPriorityV2, AlarmV2Dto } from '@/features/alarms/v2/contract';

/**
 * Mock of the API correlator (AD-B5) over a list of v2 alarms: alarms of one signature (category, rule type,
 * direction) whose pick-ups are at most `WINDOW_MS` apart form one incident. Meter-agnostic: the title comes
 * from the rule type and the number of devices, never from a device name. Pure, so the alarm detail and the
 * incident endpoints answer from the same grouping.
 *
 * Differences from `apps/api/src/alarms/engine/correlator.ts` (the mock is a look-alike, not a copy):
 * - the signature is category, rule type and direction; the tag family and the site id are ignored;
 * - titles have no "(min 0.86 x nominal)" tail and use a fixed wording per rule type;
 * - there is no quiet period: an incident ends when its last member cleared (open while any is active);
 * - the window (2 min between pick-ups) is fixed, not a site setting;
 * - alarms of an unknown rule type still group and get a generic title.
 */
export const INCIDENT_WINDOW_MS = 120_000;

const RANK: Record<AlarmPriorityV2, number> = { info: 0, low: 1, medium: 2, high: 3 };

const meters = (n: number) => `${n} meter${n === 1 ? '' : 's'}`;

function titleOf(first: AlarmV2Dto, deviceCount: number): string {
  const on = `on ${meters(deviceCount)}`;
  const low = first.direction === 'low';
  switch (first.ruleType || first.kind) {
    case 'comm_loss':
      return `Communication lost ${on}`;
    case 'voltage_ln':
      return `${low ? 'Low' : 'High'} voltage ${on}`;
    case 'frequency':
      return `${low ? 'Low' : 'High'} frequency ${on}`;
    case 'power_factor':
    case 'pf_min':
      return `Low power factor ${on}`;
    case 'demand_mdi':
      return `Demand above contract MDI ${on}`;
    case 'stale':
      return `Stale values ${on}`;
    default:
      return `${first.ruleName || first.kind} ${on}`;
  }
}

const signatureOf = (a: AlarmV2Dto): string =>
  [a.category, a.ruleType || a.kind, a.direction].filter(Boolean).join(':');

/** Incidents newest first (startedAt, then id), each with the ids of its alarms. */
export function groupIncidents(
  alarms: readonly AlarmV2Dto[],
  windowMs: number = INCIDENT_WINDOW_MS,
): IncidentDetailDto[] {
  const sorted = alarms
    .filter((a) => !a.suppressed)
    .sort((x, y) => Date.parse(x.startedAt) - Date.parse(y.startedAt) || x.id.localeCompare(y.id));
  interface Acc {
    first: AlarmV2Dto;
    members: AlarmV2Dto[];
    last: number;
  }
  const open = new Map<string, Acc>();
  const all: Acc[] = [];
  for (const a of sorted) {
    const sig = signatureOf(a);
    const t = Date.parse(a.startedAt);
    let acc = open.get(sig);
    if (!acc || t - acc.last > windowMs) {
      acc = { first: a, members: [], last: t };
      open.set(sig, acc);
      all.push(acc);
    }
    acc.members.push(a);
    acc.last = t;
  }
  return all
    .map((acc): IncidentDetailDto => {
      const devices = new Set(acc.members.map((m) => m.deviceId).filter((d): d is string => !!d));
      const ongoing = acc.members.some((m) => m.state === 'active');
      const ended = Math.max(...acc.members.map((m) => Date.parse(m.clearedAt ?? m.startedAt)));
      return {
        id: `inc-${acc.first.id}`,
        siteId: acc.first.siteId,
        signature: signatureOf(acc.first),
        category: acc.first.category,
        title: titleOf(acc.first, devices.size),
        startedAt: acc.first.startedAt,
        endedAt: ongoing ? null : new Date(ended).toISOString(),
        maxPriority: acc.members.reduce<AlarmPriorityV2>(
          (p, m) => (RANK[m.priority] > RANK[p] ? m.priority : p),
          acc.first.priority,
        ),
        alarmCount: acc.members.length,
        deviceCount: devices.size,
        alarmIds: acc.members.map((m) => m.id),
      };
    })
    .sort((x, y) => y.startedAt.localeCompare(x.startedAt) || y.id.localeCompare(x.id));
}

/** The incident an alarm belongs to (what `GET /alarms/:id` returns as `incident`), without the ids. */
export function incidentOfAlarm(
  alarm: AlarmV2Dto,
  alarms: readonly AlarmV2Dto[],
): Omit<IncidentDetailDto, 'alarmIds'> | null {
  const inc = groupIncidents(alarms).find((i) => i.alarmIds.includes(alarm.id));
  if (!inc) return null;
  const { alarmIds: _ids, ...dto } = inc;
  void _ids;
  return dto;
}
