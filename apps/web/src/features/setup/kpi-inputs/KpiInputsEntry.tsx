import { KpiInputsPage } from './KpiInputsPage';

/** Setup > KPI inputs (B5.7a). Read by every signed-in role (`data.read`); engineers and admins edit (`settings.write`). */
export function KpiInputsEntry() {
  return <KpiInputsPage />;
}
