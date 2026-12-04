import type { V2GadgetProps } from '../registry';
import { ComponentCostView } from './CostViews';

/** Plant Summary "Energy Cost Breakdown": the component split of the period total. */
export function CostBreakdownBody({ doc, period, sources }: V2GadgetProps) {
  return <ComponentCostView doc={doc} preset={period} sources={sources} fallback="last_30d" />;
}
