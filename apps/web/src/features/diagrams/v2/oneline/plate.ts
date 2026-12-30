import {
  statusProps,
  type PlateAlarm,
  type PlatePriority,
  type PlateRow,
  type PlateState,
} from '@/design/faceplate';
import type { ShiftEnergy } from '@/shared/api/shiftEnergy';
import { meterStateOf } from '@/shared/live/meterState';
import { fmtNumber } from '@/shared/lib/format';
import { fmtSiteTime } from '@/shared/lib/time';
import { alarmNotes } from './alarmNotes';
import type { LeadingAlarm, LiveMap, MeterBadge, MeterLive } from './model';

/** Everything one meter's plate, hover box and CSV line say. Flat values only, so that a plate can be memoised. */
export interface PlateData {
  state: PlateState;
  status: string;
  /** Colour of the status written outside the plate. */
  statusColour: string;
  /** Shorter forms of the status, for a plate without the room. */
  statusShort: string;
  /**
   * Which alarm it is, where the status does not say it: a live "Overcurrent n%", an ended alarm, and every
   * alarm of a meter without data.
   */
  alarmText?: string;
  alarmEnded: boolean;
  priority?: PlatePriority;
  alarmRow: PlateRow;
  kw: number | null;
  amps: number | null;
  kwh: number | null;
  energyLabel: 'This shift' | 'Shift, partial';
  /** Why a value is missing, what part of the shift has data, shelved alarms. One line each. */
  notes: string;
}

export interface PlateContext {
  live: LiveMap;
  badges: ReadonlyMap<string, MeterBadge>;
  /** Shelved alarms per meter (not counted, told in the hover box). */
  shelved: ReadonlyMap<string, number>;
  energy: ShiftEnergy;
  /** The live stream is down and the last poll failed: nothing on screen is current. */
  screenStale: boolean;
  now: number;
}

/** The text of the alarm for the plate; "Overcurrent n%" needs a live current above the limit of a current alarm. */
export function plateAlarm(
  lead: LeadingAlarm,
  count: number,
  live: MeterLive | undefined,
  priority: PlatePriority,
): PlateAlarm {
  const ended = lead.state !== 'active';
  const limit = lead.threshold;
  const value = lead.tagKey ? (live?.currents?.[lead.tagKey] ?? null) : null;
  // only a limit in amperes: not a change per time (rate of change) and not a percent of a rating
  const highCurrent =
    !ended &&
    lead.ruleType === 'threshold' &&
    lead.direction === 'high' &&
    (lead.unit === 'A' || lead.unit === '') &&
    limit !== null &&
    value !== null &&
    value > limit;
  return {
    message: lead.message,
    priority,
    tagKey: lead.tagKey,
    ...(highCurrent ? { highCurrent: { value, limit } } : {}),
    acknowledged: lead.acknowledged,
    ended,
    others: count - 1,
  };
}

export function plateData(deviceId: string, ctx: PlateContext): PlateData {
  const l = ctx.live.get(deviceId);
  const badge = ctx.badges.get(deviceId);
  const meter = meterStateOf(!!l?.online, l?.lastSeen);
  const link: PlateState =
    meter.kind === 'never' ? 'never' : !meter.online ? 'lost' : l?.late ? 'late' : 'live';
  const dead = link === 'never' || link === 'lost' || ctx.screenStale;
  const e = ctx.energy.state === 'ready' ? ctx.energy.byDevice.get(deviceId) : undefined;
  // a meter without current data has no live current: no percentage from the last one read
  const alarm = badge
    ? plateAlarm(badge.lead, badge.count, dead ? undefined : l, badge.priority as PlatePriority)
    : undefined;
  const status = statusProps({
    state: link,
    since: meter.since,
    now: new Date(ctx.now),
    screenStale: ctx.screenStale,
    ...(alarm ? { alarm } : {}),
  });

  const notes: string[] = [];
  if (!dead) {
    if (l?.kwNote) notes.push(`Power: ${l.kwNote}`);
    if (l?.iNote) notes.push(`Current: ${l.iNote}`);
    if (ctx.energy.state === 'half_hour')
      notes.push(
        'Energy of the shift: no figure, the production day does not start on a whole hour',
      );
    else if (ctx.energy.state === 'error') notes.push('Energy of the shift: could not be read');
    else if (ctx.energy.state === 'loading') notes.push('Energy of the shift: being read');
    else if (!e || e.kwh === null) notes.push('Energy of the shift: not measured');
    else if (e.partial && e.coverage !== null)
      notes.push(`Data for ${fmtNumber(Math.floor(e.coverage * 100), 0)} % of this shift`);
  }
  const shelved = ctx.shelved.get(deviceId);
  if (shelved) notes.push(`${shelved} ${shelved === 1 ? 'alarm' : 'alarms'} shelved`);

  return {
    ...status,
    // under the plate an alarm is told in shorter words rather than cut; a lost meter keeps its own forms
    ...(badge && !dead
      ? {
          statusShort: alarmNotes({
            ...badge.lead,
            priority: badge.priority,
            count: badge.count,
            highCurrent: alarm?.highCurrent,
          })
            .slice(1)
            .join('\n'),
        }
      : {}),
    kw: dead ? null : (l?.kw ?? null),
    amps: dead ? null : (l?.iAvg ?? null),
    kwh: dead ? null : (e?.kwh ?? null),
    energyLabel: !dead && e?.partial ? 'Shift, partial' : 'This shift',
    notes: notes.join('\n'),
  };
}

/** "Shift B since 14:00", for the hover box; empty while the calendar is not read. */
export function shiftText(energy: ShiftEnergy): string {
  const s = energy.shift;
  if (!s) return '';
  const name = /^shift/i.test(s.name) ? s.name : `Shift ${s.name}`;
  return `${name} since ${fmtSiteTime(s.start)}`;
}
