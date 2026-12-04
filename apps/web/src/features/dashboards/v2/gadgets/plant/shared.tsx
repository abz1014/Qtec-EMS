import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { resolvePeriod, type GadgetDoc, type PeriodPreset } from '@qtech-ems/contracts';
import type { GadgetCsv } from '@/design/gadget';
import { readPresetColors } from '@/design/charts/presets';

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
) {
  const now = useNow();
  const preset = period ?? doc.period ?? fallback;
  return useMemo(() => resolvePeriod(preset, now), [preset, now]);
}

/**
 * CSV hand-over. The card asks for the CSV synchronously while the data lives in hooks of the body, so the
 * body publishes its table here and `lazyCsv` returns an object whose fields read the latest table when the
 * export (or the maximize table) uses them. (The scaffold's shared `useGadgetCsv` hook replaces this when it
 * lands; the two have the same shape.)
 */
const published = new Map<string, GadgetCsv>();
const csvKey = (docId: string, period: PeriodPreset | null) => `${docId}|${period ?? ''}`;

export function usePublishCsv(docId: string, period: PeriodPreset | null, csv: GadgetCsv | null) {
  const key = csvKey(docId, period);
  useEffect(() => {
    if (csv) published.set(key, csv);
    else published.delete(key);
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

/** Loading, error and empty states of the plant bodies. */
export function PlantState({
  kind,
  message,
  onRetry,
}: {
  kind: 'loading' | 'error' | 'empty';
  message?: string;
  onRetry?: () => void;
}): ReactNode {
  if (kind === 'loading')
    return (
      <div className="pl-state-msg" role="status" aria-busy="true">
        Loading…
      </div>
    );
  return (
    <div className="pl-state-msg" role={kind === 'error' ? 'alert' : undefined}>
      <p>{message}</p>
      {kind === 'error' && onRetry && (
        <button type="button" className="pl-retry" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

/** Blend a #rrggbb colour toward white (mockup `mixHex`). */
export function mixHex(hex: string, w: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1]!, 16);
  const c = (v: number) => Math.round(v + (255 - v) * w);
  return `rgb(${c((n >> 16) & 255)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

/** Brand series colours, lightened variants beyond the base colours (mockup `palette`). */
export function palette(
  n: number,
  series: readonly string[] = readPresetColors().series,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++)
    out.push(
      i < series.length
        ? series[i]!
        : mixHex(series[i % series.length]!, 0.35 + 0.15 * Math.floor(i / series.length)),
    );
  return out;
}

/** en-US grouping with a fixed number of decimals ("-" for no value), as the mockup's `F.num`. */
export function num(n: number | null | undefined, dp = 0): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

/** Rounds for a CSV cell; a missing value is an empty cell. */
export const csvNum = (n: number | null | undefined, dp = 2): number | '' =>
  n === null || n === undefined || !Number.isFinite(n) ? '' : +n.toFixed(dp);
