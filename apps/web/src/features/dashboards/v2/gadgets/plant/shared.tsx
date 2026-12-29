import { isStoppedNote, notesOfScope, type NodeEnergy } from '@qtech-ems/contracts';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePeriodCut } from '@/shared/api/queries';
import { resolvePeriod, type GadgetDoc, type PeriodPreset } from '@qtech-ems/contracts';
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
  const cut = usePeriodCut();
  return useMemo(() => resolvePeriod(preset, now, 'none', cut), [preset, now, cut]);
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

/** Rounds for a CSV cell; a missing value is null (a dash in the table, an empty cell in the file). */
export const csvNum = (n: number | null | undefined, dp = 2): number | null =>
  n === null || n === undefined || !Number.isFinite(n) ? null : +n.toFixed(dp);

/** The API's lines for an incomer that stops inside the period, among the chosen nodes (F-11). */
export function StoppedNotes({
  node,
  picked,
}: {
  node: NodeEnergy;
  picked: readonly { id: string }[] | null;
}) {
  const lines = notesOfScope(
    node.warnings.filter(isStoppedNote),
    node.nodes.map((n) => ({ ...n, id: n.nodeId })),
    picked?.map((p) => p.id) ?? [],
  );
  return lines.length === 0 ? null : (
    <p className="held-note" role="note" data-testid="stopped-note">
      {[...new Set(lines)].join(' ')}
    </p>
  );
}
