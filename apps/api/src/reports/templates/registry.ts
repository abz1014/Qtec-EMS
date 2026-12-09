import { REPORT_TEMPLATE_IDS, type ReportTemplateId } from '@qtech-ems/contracts';
import { ReportError, type ReportTemplate } from '../report.model';

export type ReportRegistry = Readonly<Record<ReportTemplateId, ReportTemplate>>;

const LABELS: Record<ReportTemplateId, [string, string]> = {
  energy_usage: ['Energy Usage', 'Energy used by the chosen meters over a period.'],
  demand_mdi: ['Demand / MDI', 'Peak demand and maximum demand indicator.'],
  power_factor: ['Power Factor', 'Power factor and the time it spends under a threshold.'],
  data_health: ['Data Health', 'How complete the data of each meter is.'],
  alarm_summary: ['Alarm Summary', 'Alarms raised in the period, by priority and source.'],
  co2: ['CO2', 'Carbon emissions from the energy used.'],
};

/** A template that is not built yet: building it fails with a 422. */
export function stubTemplate(id: ReportTemplateId): ReportTemplate {
  const [label, description] = LABELS[id];
  return {
    id,
    label,
    description,
    build(): Promise<never> {
      return Promise.reject(new ReportError(`The ${label} report is not available yet.`, 422));
    },
  };
}

/**
 * The six templates by id. Pass the built ones (B5.4t, B5.5); every other id keeps its stub, so the registry
 * always answers for all six ids.
 */
export function createReportRegistry(templates: readonly ReportTemplate[] = []): ReportRegistry {
  const byId = new Map<ReportTemplateId, ReportTemplate>();
  for (const t of templates) {
    if (!REPORT_TEMPLATE_IDS.includes(t.id)) throw new Error(`Unknown report template ${t.id}`);
    if (byId.has(t.id)) throw new Error(`Report template ${t.id} registered twice`);
    byId.set(t.id, t);
  }
  const out = {} as Record<ReportTemplateId, ReportTemplate>;
  for (const id of REPORT_TEMPLATE_IDS) out[id] = byId.get(id) ?? stubTemplate(id);
  return out;
}
