import type { QueryClient, QueryKey } from '@tanstack/react-query';

/** The queries of the screens with a held note that read energy from the counters (first part of their key). */
const FIGURES = new Set([
  'node-energy',
  'energy-average',
  'energy-balance',
  'cost',
  'device-energy',
  // summed from the same stored minutes (F-2)
  'demand',
  'trends-v2-energy',
  'trends-v2-builder-energy',
  'trends-v2-saved-energy',
  'trends-explorer-energy',
  'shift-energy',
]);

export const isEnergyFigure = (key: QueryKey): boolean =>
  FIGURES.has(key[0] as string) && key[1] !== 'tariff';

const running = new WeakMap<QueryClient, Promise<void>>();

/**
 * Reads the energy on screen again. Notes that change in the same render share one reading. Rejects when a figure
 * that is on screen could not be read; one that never loaded holds no note back.
 */
export function readFiguresAgain(qc: QueryClient): Promise<void> {
  let run = running.get(qc);
  if (!run) {
    run = Promise.resolve().then(() => {
      running.delete(qc);
      return qc.refetchQueries(
        {
          type: 'active',
          predicate: (q) => isEnergyFigure(q.queryKey) && q.state.data !== undefined,
        },
        { throwOnError: true },
      );
    });
    running.set(qc, run);
  }
  return run;
}
