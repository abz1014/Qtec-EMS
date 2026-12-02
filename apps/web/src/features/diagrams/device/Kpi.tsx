import type { ReactNode } from 'react';
import { Pill, QualityPill, QualityValue, type ShapeKind } from '@/design';
import { fmtNumber } from '@/shared/lib/format';
import { isDisplayable } from '@/design';
import type { Status } from './limits';
import { STATUS_TEXT } from './limits';

export interface ValProps {
  value: number | null;
  quality: number;
  digits?: number;
  unit?: string;
  offline?: boolean;
}

/** One number with its quality rules; an offline meter shows a dash and the reason, never a stale number. */
export function Val({ value, quality, digits = 1, unit, offline }: ValProps) {
  if (offline) {
    return (
      <span className="q-val">
        <span aria-label="no value">—</span>
        <span className="q-why">Meter offline</span>
      </span>
    );
  }
  return (
    <QualityValue
      value={value}
      quality={quality}
      unit={unit}
      format={(v) => fmtNumber(v, digits)}
    />
  );
}

const SHAPE: Record<Status, ShapeKind> = { ok: 'ok', warn: 'warn', bad: 'bad' };

export interface KpiProps {
  label: string;
  value: number | null;
  quality: number;
  digits: number;
  unit: string;
  offline: boolean;
  /** Reference context: what "normal" is for this value. Always present. */
  reference: ReactNode;
  status?: Status | null;
  /** Deviation text, already filtered to > 2 %. */
  note?: string | null;
  /** e.g. "lag" / "lead". */
  suffix?: string;
}

export function Kpi({
  label,
  value,
  quality,
  digits,
  unit,
  offline,
  reference,
  status,
  note,
  suffix,
}: KpiProps) {
  const ok = !offline && isDisplayable(quality, value);
  return (
    <div className="rounded-xl border border-[var(--hairline)] p-3" role="group" aria-label={label}>
      <div className="text-xs text-[var(--muted)]">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">
        <Val value={value} quality={quality} digits={digits} unit={unit} offline={offline} />
        {ok && suffix && (
          <span className="ml-1 text-xs font-normal text-[var(--muted)]">{suffix}</span>
        )}
      </div>
      <div className="mt-1 text-xs text-[var(--muted)]">{reference}</div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {offline ? null : <QualityPill quality={quality} />}
        {ok && status && (
          <Pill tone={SHAPE[status]} shape>
            {STATUS_TEXT[status]}
          </Pill>
        )}
        {ok && note && <span className="text-xs text-[var(--muted)]">{note}</span>}
      </div>
    </div>
  );
}
