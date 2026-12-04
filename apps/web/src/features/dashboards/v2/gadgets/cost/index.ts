import { registerV2Gadget } from '../registry';
import { lazyCsv } from '../energy/shared';
import { CostBreakdownBody } from './CostBreakdownBody';
import { CostTotalBody } from './CostTotalBody';

/** Cost group (D4): cost_total (four views) and cost_breakdown. K1 `GET /cost`. */
export function register(): void {
  registerV2Gadget({
    type: 'cost_total',
    Body: CostTotalBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'energy-cost'),
  });
  registerV2Gadget({
    type: 'cost_breakdown',
    Body: CostBreakdownBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'energy-cost-breakdown'),
  });
}
