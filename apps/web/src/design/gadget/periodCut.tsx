import { createContext, useContext } from 'react';
import { productionDayAt, todayLabel, type PeriodCut } from '@qtech-ems/contracts';

/**
 * The site's production calendar for the design layer (F-1b). The signed-in app provides it
 * (`PeriodCutBoundary`); without it (tests, kits) period ranges cut at midnight and "Today" has no day start.
 */
export const PeriodCutContext = createContext<PeriodCut | null>(null);

export const usePeriodCutContext = (): PeriodCut | null => useContext(PeriodCutContext);

/** "Today (since 06:00)" for the running production day; null without a calendar. */
export function todayWithStart(cut: PeriodCut | null, now: number = Date.now()): string | null {
  return cut ? todayLabel(productionDayAt(cut.rules, cut.timeZone, now).dayStart) : null;
}
