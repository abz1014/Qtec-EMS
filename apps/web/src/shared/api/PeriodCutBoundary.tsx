import type { ReactNode } from 'react';
import { PeriodCutContext } from '@/design/gadget/periodCut';
import { usePeriodCut } from './queries';

/** Hands the site's production calendar to the design layer (period ranges and the "Today" option). Signed-in only. */
export function PeriodCutBoundary({ children }: { children: ReactNode }) {
  const cut = usePeriodCut();
  return <PeriodCutContext.Provider value={cut}>{children}</PeriodCutContext.Provider>;
}
