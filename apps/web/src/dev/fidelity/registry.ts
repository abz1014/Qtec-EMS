import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

/**
 * Fidelity pages for `/__fidelity/:id` (mock builds only): id -> lazy component. Scaffold X1.0 owns this
 * file; add a line when a task lands a new page and request it under "Follow-ups for the scaffold owner".
 * Owners, wave 2 (page id -> task): kit-*: C1; page-x-copy-summary, page-21: D5; page-01: D1; page-02..04: D4;
 * page-05..08: D2; page-09, page-10, page-x-balance, page-x-health: D3; page-11: G1; page-13, page-14: G2;
 * page-15, page-16, page-22: T1; page-17, page-x-unacked, page-x-history, page-x-priority, page-x-events: L1;
 * page-18, page-19, page-x-saved-reports: R1a; page-20: R1b. Each task asks X2.0 for its line (batched).
 */
export const fidelityRegistry: Record<string, LazyExoticComponent<ComponentType>> = {
  'kit-01': lazy(() => import('./kit-01')), // owner: C1
  'kit-09': lazy(() => import('./kit-09')), // owner: C1
  faceplate: lazy(() => import('./faceplate')), // owner: FP-1, practice page
};
