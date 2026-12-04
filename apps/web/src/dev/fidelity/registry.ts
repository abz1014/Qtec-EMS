import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

/**
 * Fidelity pages for `/__fidelity/:id` (mock builds only): id -> lazy component. Scaffold X1.0 owns this
 * file; add a line when a task lands a new page and request it under "Follow-ups for the scaffold owner".
 */
export const fidelityRegistry: Record<string, LazyExoticComponent<ComponentType>> = {
  'kit-01': lazy(() => import('./kit-01')), // owner: C1
  'kit-09': lazy(() => import('./kit-09')), // owner: C1
};
