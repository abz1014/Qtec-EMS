import {
  REPORT_PREVIEW_TEMPLATES,
  REPORT_TEMPLATE_SLUGS,
  type ReportTemplateId,
} from '@qtech-ems/contracts';

export interface ReportTemplate {
  id: ReportTemplateId;
  slug: string;
  title: string;
  /** Shown with the Preview badge. No template has one now (B5.6c: every template shows real data). */
  preview: boolean;
  desc: string;
}

const DESC: Record<ReportTemplateId, [string, string]> = {
  energy_usage: [
    'Energy Usage',
    'Energy consumed (kWh) per hour, day or month for the selected meters, with cost and carbon.',
  ],
  demand_mdi: [
    'Demand / MDI',
    'Peak demand (kW) per period against the contract maximum demand indicator.',
  ],
  power_factor: [
    'Power Factor',
    'Average power factor per period from kWh and kvarh, flagging periods below 0.90.',
  ],
  data_health: [
    'Data Health',
    'Meter availability and communication status over the period. Retired meters are excluded.',
  ],
  alarm_summary: [
    'Alarm Summary',
    'Alarms raised in the period by priority, with the full list below.',
  ],
  co2: [
    'CO2 Emissions',
    'Carbon emissions (tCO2e) from energy use and the configured grid emission factor.',
  ],
};

export const TEMPLATES: ReportTemplate[] = (Object.keys(DESC) as ReportTemplateId[]).map((id) => ({
  id,
  slug: REPORT_TEMPLATE_SLUGS[id],
  title: DESC[id][0],
  preview: REPORT_PREVIEW_TEMPLATES.includes(id),
  desc: DESC[id][1],
}));

export const templateBySlug = (slug: string): ReportTemplate | undefined =>
  TEMPLATES.find((t) => t.slug === slug);
export const templateById = (id: string): ReportTemplate | undefined =>
  TEMPLATES.find((t) => t.id === id);
export const templateByTitle = (title: string): ReportTemplate | undefined =>
  TEMPLATES.find((t) => t.title === title);
