import { productionDayAt } from '@qtech-ems/contracts';
import { toDateInput, type DetailPeriod } from './detailPeriod';

const ENERGY_TAGS = ['e_act_del', 'e_act_rec', 'e_react_del'];

/** /trends/energy with the same meters and period preselected (the Trends page reads these params). */
export function trendsHref(
  measurement: string,
  deviceIds: string[] | null,
  period: DetailPeriod,
): string {
  const q = new URLSearchParams();
  if (deviceIds && deviceIds.length) q.set('meters', deviceIds.join(','));
  if (ENERGY_TAGS.includes(measurement)) q.set('metric', measurement);
  switch (period.key) {
    case 'today':
      q.set('preset', 'today');
      break;
    case 'yesterday':
      q.set('preset', 'yesterday');
      break;
    case 'last_7d':
      q.set('preset', '7d');
      break;
    case 'this_month':
      q.set('preset', 'month');
      break;
    case 'last_30d':
      q.set('preset', '30d');
      break;
    default: {
      q.set('preset', 'custom');
      // a window cut on the production day is named by the date each production day starts
      const date = (ms: number) =>
        period.cut
          ? productionDayAt(period.cut.rules, period.cut.timeZone, ms).label
          : toDateInput(ms);
      q.set('from', date(period.current.from));
      q.set('to', date(period.current.to - 1));
    }
  }
  return `/trends/energy?${q.toString()}`;
}
