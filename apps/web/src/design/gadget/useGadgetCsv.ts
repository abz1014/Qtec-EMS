import { createContext, useContext, useEffect, useId } from 'react';
import type { GadgetCsv } from './MaximizeOverlay';

/** Set by `GadgetCard`: bodies report their tabular data through it (see `useGadgetCsv`). */
export const GadgetCsvContext = createContext<
  ((key: string, csv: GadgetCsv | null) => void) | null
>(null);

/**
 * Reports the tabular data a gadget body holds (it lives in the body's own query hooks, which the card's
 * synchronous `toCsv` prop cannot reach). Export CSV and the maximize table stay disabled until the body
 * reports non-null data. Pass a memoised value (`useMemo`), or it re-registers every render.
 * `toCsv` on the card, when given, still wins.
 */
export function useGadgetCsv(csv: GadgetCsv | null): void {
  const register = useContext(GadgetCsvContext);
  const key = useId();
  useEffect(() => {
    register?.(key, csv);
    return () => register?.(key, null);
  }, [register, key, csv]);
}
