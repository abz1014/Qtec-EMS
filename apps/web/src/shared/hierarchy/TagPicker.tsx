import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import type { DeviceTag } from '@qtech-ems/contracts';
import { Field, Select } from '@/design';
import { api } from '@/shared/api/client';
import { queryKeys } from '@/shared/api/queries';

/** Most meters whose templates are read for one picker; a whole-site scope on a big plant stops here. */
export const TAG_PICKER_MAX_DEVICES = 40;

export interface ScopedTag {
  key: string;
  unit: string | null;
  isCounter: boolean;
  /** How many of the scoped meters report this tag. */
  count: number;
}

export interface ScopedTags {
  tags: ScopedTag[];
  /** Meters whose template was read. */
  total: number;
  /** More meters are in scope than were read. */
  capped: boolean;
  isPending: boolean;
  /** Templates that could not be loaded. */
  failed: number;
}

/**
 * The tag keys that exist in the templates of the scoped devices (`GET /devices/:id/tags`), merged by key.
 * Nothing is listed that no scoped template defines: the EMS works with any meter, so there is no fixed list.
 */
export function useScopedTags(deviceIds: readonly string[]): ScopedTags {
  const ids = useMemo(() => [...new Set(deviceIds)].slice(0, TAG_PICKER_MAX_DEVICES), [deviceIds]);
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: queryKeys.deviceTags(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => api.deviceTags(id, signal),
      staleTime: 5 * 60_000,
    })),
  });
  const data = results.map((r) => r.data);
  const sig = results.map((r) => `${r.status}:${r.dataUpdatedAt}`).join('|');
  return useMemo(() => {
    const byKey = new Map<string, ScopedTag>();
    let failed = 0;
    for (const d of data) {
      if (!Array.isArray(d)) continue;
      for (const tg of d as DeviceTag[]) {
        const cur = byKey.get(tg.key);
        if (cur) cur.count += 1;
        else byKey.set(tg.key, { key: tg.key, unit: tg.unit, isCounter: tg.is_counter, count: 1 });
      }
    }
    for (const r of results) if (r.isError) failed += 1;
    return {
      tags: [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key)),
      total: ids.length,
      capped: new Set(deviceIds).size > TAG_PICKER_MAX_DEVICES,
      isPending: results.some((r) => r.isPending),
      failed,
    };
    // `sig` stands for the query results: it changes exactly when one of them does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, ids, deviceIds]);
}

const optionText = (t: ScopedTag, total: number) =>
  `${t.key}${t.unit ? ` (${t.unit})` : ''}${total > 1 && t.count < total ? ` - ${t.count} of ${total} meters` : ''}`;

function scopeHint(s: ScopedTags): string {
  if (s.total === 0) return 'No meter is in scope, so there are no tags to choose from.';
  const base = `Tags reported by the ${s.total} meter${s.total === 1 ? '' : 's'} in scope.`;
  return s.capped ? `${base} Only the first ${TAG_PICKER_MAX_DEVICES} meters were read.` : base;
}

/** One tag of the scoped templates. A saved key that no scoped template has stays visible and is marked. */
export function TagPicker({
  label = 'Tag',
  deviceIds,
  value,
  onChange,
  disabled,
  error,
}: {
  label?: string;
  deviceIds: readonly string[];
  value: string;
  onChange: (key: string) => void;
  disabled?: boolean;
  error?: string;
}) {
  const s = useScopedTags(deviceIds);
  const listed = s.tags.some((t) => t.key === value);
  const missing = value !== '' && !listed && !s.isPending;
  return (
    <Field
      label={label}
      hint={s.isPending ? 'Loading tags...' : scopeHint(s)}
      error={
        error ??
        (missing && s.failed === 0
          ? 'No meter in scope reports this tag. Choose another tag or widen the scope.'
          : undefined)
      }
    >
      <Select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose a tag</option>
        {missing && <option value={value}>{value} (not reported)</option>}
        {s.tags.map((t) => (
          <option key={t.key} value={t.key}>
            {optionText(t, s.total)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Several tags of the scoped templates (for example the phase tags of a limit). */
export function TagMultiPicker({
  label,
  deviceIds,
  value,
  onChange,
  disabled,
  max = 6,
  error,
}: {
  label: string;
  deviceIds: readonly string[];
  value: readonly string[];
  onChange: (keys: string[]) => void;
  disabled?: boolean;
  max?: number;
  error?: string;
}) {
  const s = useScopedTags(deviceIds);
  const keys = [...new Set([...value, ...s.tags.map((t) => t.key)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const info = new Map(s.tags.map((t) => [t.key, t]));
  const toggle = (k: string, on: boolean) =>
    onChange(on ? [...value, k].slice(0, max) : value.filter((x) => x !== k));
  return (
    <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0">
      <legend className="p-0 text-xs font-semibold text-muted">{label}</legend>
      <span className="q-hint">
        {s.isPending ? 'Loading tags...' : `${scopeHint(s)} Up to ${max}.`}
      </span>
      <div className="grid max-h-40 gap-1 overflow-auto sm:grid-cols-2">
        {keys.map((k) => {
          const t = info.get(k);
          return (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={value.includes(k)}
                disabled={disabled || (!value.includes(k) && value.length >= max)}
                onChange={(e) => toggle(k, e.target.checked)}
                className="h-4 w-4 accent-[var(--brand)]"
              />
              {t ? optionText(t, s.total) : `${k} (not reported)`}
            </label>
          );
        })}
      </div>
      {error && (
        <span className="q-err" role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}
