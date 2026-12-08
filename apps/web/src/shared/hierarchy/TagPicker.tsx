import { useId, useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import type { DeviceTag } from '@qtech-ems/contracts';
import { Field, Select } from '@/design';
import { api } from '@/shared/api/client';
import { queryKeys, useDevices } from '@/shared/api/queries';

/** The stale rule's "any tag" key. */
export const ANY_TAG = '*';

export interface ScopedTag {
  key: string;
  unit: string | null;
  isCounter: boolean;
  /** How many of the scoped meters report this tag. */
  count: number;
}

export interface ScopedTags {
  tags: ScopedTag[];
  /** Meters in scope. */
  total: number;
  isPending: boolean;
  /** Templates whose tags could not be loaded. */
  failed: number;
}

/**
 * The tag keys that exist in the templates of the scoped devices (`GET /devices/:id/tags`), merged by key.
 * Tags belong to the template, so the scoped devices are grouped by `template` (from `GET /devices`) and one
 * device per template is read, however many meters are in scope. A device the list does not know is read on its
 * own. Nothing is listed that no scoped template defines: the EMS works with any meter, so there is no fixed list.
 */
export function useScopedTags(deviceIds: readonly string[]): ScopedTags {
  const devices = useDevices();
  const ids = useMemo(() => [...new Set(deviceIds)], [deviceIds]);
  const groups = useMemo(() => {
    const tpl = new Map((devices.data ?? []).map((d) => [d.id, d.template]));
    const by = new Map<string, { rep: string; count: number }>();
    for (const id of ids) {
      const key = tpl.has(id) ? `template:${tpl.get(id)}` : `device:${id}`;
      const g = by.get(key);
      if (g) g.count += 1;
      else by.set(key, { rep: id, count: 1 });
    }
    return [...by.values()];
  }, [ids, devices.data]);
  const results = useQueries({
    queries: groups.map((g) => ({
      queryKey: queryKeys.deviceTags(g.rep),
      queryFn: ({ signal }: { signal: AbortSignal }) => api.deviceTags(g.rep, signal),
      staleTime: 5 * 60_000,
      enabled: !devices.isPending,
    })),
  });
  const sig = results.map((r) => `${r.status}:${r.dataUpdatedAt}`).join('|');
  return useMemo(() => {
    const byKey = new Map<string, ScopedTag>();
    results.forEach((r, i) => {
      if (!Array.isArray(r.data)) return;
      for (const tg of r.data as DeviceTag[]) {
        const cur = byKey.get(tg.key);
        const n = groups[i]!.count;
        if (cur) cur.count += n;
        else byKey.set(tg.key, { key: tg.key, unit: tg.unit, isCounter: tg.is_counter, count: n });
      }
    });
    return {
      tags: [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key)),
      total: ids.length,
      isPending: devices.isPending || results.some((r) => r.isPending),
      failed: results.filter((r) => r.isError).length,
    };
    // `sig` stands for the query results: it changes exactly when one of them does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, ids, groups, devices.isPending]);
}

const optionText = (t: ScopedTag, total: number) =>
  `${t.key}${t.unit ? ` (${t.unit})` : ''}${total > 1 && t.count < total ? ` - ${t.count} of ${total} meters` : ''}`;

function scopeHint(s: ScopedTags): string {
  if (s.total === 0) return 'No meter is in scope, so there are no tags to choose from.';
  return `Tags reported by the ${s.total} meter${s.total === 1 ? '' : 's'} in scope.`;
}

/** One tag of the scoped templates. A saved key that no scoped template has stays visible and is marked. */
export function TagPicker({
  label = 'Tag',
  deviceIds,
  value,
  onChange,
  disabled,
  error,
  anyOption,
}: {
  label?: string;
  deviceIds: readonly string[];
  value: string;
  onChange: (key: string) => void;
  disabled?: boolean;
  error?: string;
  /** Offer `*`: any tag, judged on the device's newest reading (the stale rule). */
  anyOption?: boolean;
}) {
  const s = useScopedTags(deviceIds);
  const listed = s.tags.some((t) => t.key === value);
  const missing = value !== '' && !listed && !s.isPending && !(anyOption && value === ANY_TAG);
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
        {anyOption && <option value={ANY_TAG}>Any tag (newest reading)</option>}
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
  const id = useId();
  const s = useScopedTags(deviceIds);
  const keys = [...new Set([...value, ...s.tags.map((t) => t.key)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const info = new Map(s.tags.map((t) => [t.key, t]));
  const toggle = (k: string, on: boolean) =>
    onChange(on ? [...value, k].slice(0, max) : value.filter((x) => x !== k));
  return (
    <fieldset
      className="m-0 grid min-w-0 gap-1 border-0 p-0"
      aria-describedby={`${id}-h${error ? ` ${id}-e` : ''}`}
    >
      <legend className="p-0 text-xs font-semibold text-muted">{label}</legend>
      <span id={`${id}-h`} className="q-hint">
        {s.isPending ? 'Loading tags...' : `${scopeHint(s)} Up to ${max}.`}
      </span>
      <div
        className="grid max-h-40 gap-1 overflow-auto sm:grid-cols-2"
        // A scrollable list with every box disabled (viewer) would have no keyboard way to scroll.
        tabIndex={disabled ? 0 : undefined}
      >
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
        <span id={`${id}-e`} className="q-err" role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}
