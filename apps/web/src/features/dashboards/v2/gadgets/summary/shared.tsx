import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePeriodCut } from '@/shared/api/queries';
import { resolvePeriod, type GadgetDoc, type PeriodPreset } from '@qtech-ems/contracts';
import type { GadgetCsv } from '@/design/gadget';

/** Epoch ms that moves once a minute: period boundaries and "x min ago" follow the clock without churn. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** The period a body shows: the card's choice, else the document's default, else the type's own. */
export function useResolvedPeriod(
  doc: GadgetDoc,
  period: PeriodPreset | null,
  fallback: PeriodPreset,
) {
  const now = useNow();
  const preset = period ?? doc.period ?? fallback;
  const cut = usePeriodCut();
  return useMemo(() => resolvePeriod(preset, now, 'none', cut), [preset, now, cut]);
}

/**
 * CSV hand-over. The card asks for the CSV synchronously while the data lives in hooks of the body, so the body
 * publishes its table here and `lazyCsv` returns an object whose fields read the latest table when the export
 * (or the maximize table) actually uses them.
 */
export const published = new Map<string, GadgetCsv>();
const csvKey = (docId: string, period: PeriodPreset | null) => `${docId}|${period ?? ''}`;

export function usePublishCsv(docId: string, period: PeriodPreset | null, csv: GadgetCsv | null) {
  const key = csvKey(docId, period);
  useEffect(() => {
    if (csv) published.set(key, csv);
    else published.delete(key);
    // Drop the table when the body goes away (or its key changes) so the map does not keep stale data.
    return () => {
      if (published.get(key) === csv) published.delete(key);
    };
  }, [key, csv]);
}

export function lazyCsv(docId: string, period: PeriodPreset | null, filename: string): GadgetCsv {
  const key = csvKey(docId, period);
  return {
    filename,
    get headers() {
      return published.get(key)?.headers ?? [];
    },
    get rows() {
      return published.get(key)?.rows ?? [];
    },
  };
}

/** Loading, error and empty states shared by the four bodies. */
export function SumState({
  kind,
  message,
  onRetry,
  children,
}: {
  kind: 'loading' | 'error' | 'empty';
  message?: string;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  if (kind === 'loading')
    return (
      <div className="sum-state" role="status" aria-busy="true">
        Loading…
      </div>
    );
  return (
    <div className="sum-state" role={kind === 'error' ? 'alert' : undefined}>
      <p>{message}</p>
      {kind === 'error' && onRetry && (
        <button type="button" className="sum-retry" onClick={onRetry}>
          Retry
        </button>
      )}
      {children}
    </div>
  );
}
