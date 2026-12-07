import { CostTotalOptionsSchema } from '@qtech-ems/contracts';
import type { V2GadgetProps } from '../registry';
import { AreaCostView, ComponentCostView, DayCostView } from './CostViews';

/** Cost gadget: `options.view` picks stacked or grouped days, the component split or cost by area. */
export function CostTotalBody({ doc, period, sources }: V2GadgetProps) {
  const view = CostTotalOptionsSchema.safeParse(doc.options ?? {}).data?.view ?? 'by_day_stacked';
  const p = { doc, preset: period, sources, fallback: 'last_7d' as const };
  if (view === 'by_component') return <ComponentCostView {...p} fallback="last_month" />;
  if (view === 'by_area') return <AreaCostView {...p} fallback="last_month" />;
  return <DayCostView {...p} stacked={view === 'by_day_stacked'} />;
}
