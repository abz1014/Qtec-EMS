import type { RouteObject } from 'react-router-dom';
import { EmptyState, Panel } from '@/design';

function ComingLater({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <Panel>
        <EmptyState
          as="h2"
          title="Not available yet"
          description="Available in a later release."
          action={
            <>
              <p className="mt-3 text-sm text-muted">What is coming:</p>
              <ul className="mx-auto mt-1 inline-block list-disc text-left text-sm">
                {items.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </>
          }
        />
      </Panel>
    </div>
  );
}

export const reportsRoutes: RouteObject[] = [
  {
    path: '/reports',
    element: (
      <ComingLater
        title="Reports"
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
        items={[
          'Save a report setup and open it again in one click',
          'Share saved reports with your team',
          'Schedule reports to run automatically',
        ]}
      />
    ),
  },
];
