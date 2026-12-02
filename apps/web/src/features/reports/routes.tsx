import { FileText, Bookmark } from 'lucide-react';
import type { RouteObject } from 'react-router-dom';
import { Card } from '@/shared/ui';

/** Local placeholder until the A6 EmptyState primitive lands. */
function ComingLater({
  title,
  icon: Icon,
  items,
}: {
  title: string;
  icon: typeof FileText;
  items: string[];
}) {
  return (
    <Card as="section" className="mx-auto mt-8 max-w-xl p-8 text-center">
      <Icon className="mx-auto text-dim" size={32} aria-hidden="true" />
      <h1 className="mt-3 font-display text-2xl font-semibold">{title}</h1>
      <p className="mt-1 text-dim">Available in a later release.</p>
      <p className="mt-4 text-sm text-dim">What is coming:</p>
      <ul className="mx-auto mt-1 inline-block list-disc text-left text-sm">
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
    </Card>
  );
}

export const reportsRoutes: RouteObject[] = [
  {
    path: '/reports',
    element: (
      <ComingLater
        title="Reports"
        icon={FileText}
        items={[
          'Daily, weekly and monthly energy summaries',
          'Pick any meters or areas and a time range',
          'Download as PDF or Excel',
        ]}
      />
    ),
  },
  {
    path: '/saved-reports',
    element: (
      <ComingLater
        title="Saved Reports"
        icon={Bookmark}
        items={[
          'Save a report setup and open it again in one click',
          'Share saved reports with your team',
          'Schedule reports to run automatically',
        ]}
      />
    ),
  },
];
