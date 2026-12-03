import { Link } from 'react-router-dom';
import { Panel } from '@/design';

export interface ReportTemplateInfo {
  id: string;
  name: string;
  description: string;
  to: string;
}

/** Add a template here and a route in routes.tsx. */
export const REPORT_TEMPLATES_LIST: ReportTemplateInfo[] = [
  {
    id: 'energy_usage',
    name: 'Energy usage',
    description:
      'Energy per meter, feeder or area over a period, by hour, day or month. Download as CSV or print to PDF.',
    to: '/reports/energy-usage',
  },
];

export function ReportsLanding() {
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight">Reports</h1>
      <Panel title="Report templates">
        <ul className="q-rpt-cards" aria-label="Report templates">
          {REPORT_TEMPLATES_LIST.map((t) => (
            <li key={t.id}>
              <Link className="q-rpt-card" to={t.to}>
                <strong>{t.name}</strong>
                <span>{t.description}</span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-muted">
          Generated reports are kept under Saved Reports. More templates will appear here.
        </p>
      </Panel>
    </div>
  );
}
