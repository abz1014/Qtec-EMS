import { useEffect, useState } from 'react';
import type { DashboardDoc } from '@qtech-ems/contracts';
import './gadgets/builtin';
import { Gadget } from './gadgets/Gadget';
import './gadgets/gadgets.css';

const REFRESH_MS = 60_000;

/** Renders a DashboardDoc on the fixed 12-column grid. Position is list order; no editing here. */
export function DashboardRenderer({ doc, now }: { doc: DashboardDoc; now?: number }) {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (now !== undefined) return;
    const t = setInterval(() => setTick(Date.now()), REFRESH_MS);
    return () => clearInterval(t);
  }, [now]);
  const at = now ?? tick;

  return (
    <div className="gx-grid" aria-label={doc.name}>
      {doc.gadgets.map((g) => (
        <div key={g.id} className={`gx-cell gx-span-${g.span}`}>
          <Gadget gadget={g} now={at} />
        </div>
      ))}
    </div>
  );
}
