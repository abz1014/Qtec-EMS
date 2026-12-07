import { registerV2Gadget } from '../registry';
import { CarbonBody } from './carbon/CarbonBody';
import { IticBody } from './itic/IticBody';
import { PeriodCompareBody } from './periodCompare/PeriodCompareBody';
import { lazyCsv } from './shared';
import { WeatherBody } from './weather/WeatherBody';

/** Summary group (D1): carbon, period_compare (kWh and kvarh), weather, itic_scatter. */
export function register(): void {
  registerV2Gadget({
    type: 'carbon',
    Body: CarbonBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'carbon-emissions'),
  });
  registerV2Gadget({
    type: 'period_compare',
    Body: PeriodCompareBody,
    toCsv: ({ doc, period }) =>
      lazyCsv(
        doc.id,
        period,
        doc.options?.quantity === 'kvarh' ? 'reactive-energy' : 'energy-usage',
      ),
  });
  registerV2Gadget({ type: 'weather', Body: WeatherBody });
  registerV2Gadget({
    type: 'itic_scatter',
    Body: IticBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'voltage-events'),
  });
}
