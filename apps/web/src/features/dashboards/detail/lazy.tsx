import { lazy, Suspense } from 'react';
import type { GadgetDetailProps } from './GadgetDetail';

// The detail views are large and only needed once a gadget is maximized, so they load on demand.
const Loaded = lazy(() => import('./GadgetDetail').then((m) => ({ default: m.GadgetDetail })));

export function GadgetDetail(props: GadgetDetailProps) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
