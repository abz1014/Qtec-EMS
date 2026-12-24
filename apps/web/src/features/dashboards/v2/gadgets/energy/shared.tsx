import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePeriodCut } from '@/shared/api/queries';
import {
  costPeriodCut,
  resolvePeriod,
  siteParts,
  type GadgetDoc,
  type PeriodGrain,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { useGadgetCsv, type GadgetCsv } from '@/design/gadget';
import './energy.css';

/** Epoch ms that moves once a minute: period boundaries follow the clock without churn. */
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
  /**
   * false keeps midnight cuts (the Demand / MDI gadget); 'cost' cuts on the production day except for the
   * billing-month figures (owner answer C5).
   */
  productionDay: boolean | 'cost' = true,
) {
  const now = useNow();
  const preset = period ?? doc.period ?? fallback;
  const cut = usePeriodCut(productionDay !== false);
  return useMemo(() => {
    const used =
      productionDay === 'cost'
        ? costPeriodCut(preset, now, cut)
        : productionDay
          ? cut
          : undefined;
    return resolvePeriod(preset, now, 'none', used);
  }, [preset, now, cut, productionDay]);
}

/** Reports the body's table to the card (Export CSV, maximize table). `csv` must be memoised. */
export function usePublishCsv(_docId: string, _period: PeriodPreset | null, csv: GadgetCsv | null) {
  useGadgetCsv(csv);
}

/** Loading, error and empty states of the energy and cost bodies. */
export function EnState({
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
      <div className="en-state" role="status" aria-busy="true">
        Loading…
      </div>
    );
  return (
    <div className="en-state" role={kind === 'error' ? 'alert' : undefined}>
      <p>{message}</p>
      {kind === 'error' && onRetry && (
        <button type="button" className="en-retry" onClick={onRetry}>
          Retry
        </button>
      )}
      {children}
    </div>
  );
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = 86_400_000;

/** Axis label of a bucket (mockup `dayLabels`): weekday for windows up to a week, month name, else "3 Dec". */
export function axisLabel(ts: number, grain: PeriodGrain, spanMs: number): string {
  const p = siteParts(ts);
  if (grain === 'month') return MONTHS[p.m]!;
  if (grain === 'hour') return String(p.h).padStart(2, '0');
  return spanMs <= 7 * DAY ? WEEKDAYS[p.wd]! : `${p.d} ${MONTHS[p.m]}`;
}

/** Unambiguous label for CSV rows. */
export function csvLabel(ts: number, grain: PeriodGrain): string {
  const p = siteParts(ts);
  if (grain === 'month') return `${MONTHS[p.m]} ${p.y}`;
  if (grain === 'hour') return `${p.d} ${MONTHS[p.m]} ${String(p.h).padStart(2, '0')}:00`;
  return `${WEEKDAYS[p.wd]} ${p.d} ${MONTHS[p.m]}`;
}

/** A rounded number for a table cell; missing stays null so the table shows a dash (never 0, never blank). */
export const roundOrNull = (v: number | null | undefined) =>
  v === null || v === undefined ? null : Math.round(v);

/** Lighter shade of a hex colour (mockup `mix`): blend with white by t. */
export function mix(hex: string, t: number): string {
  const n = parseInt(hex.replace('#', ''), 16);
  const m = (c: number) => Math.round(c + (255 - c) * t);
  return `#${((1 << 24) | (m(n >> 16) << 16) | (m((n >> 8) & 255) << 8) | m(n & 255)).toString(16).slice(1)}`;
}
