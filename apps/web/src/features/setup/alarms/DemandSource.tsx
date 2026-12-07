import { useId, useMemo } from 'react';
import type { DemandSource, HierarchyNode } from '@qtech-ems/contracts';
import { Field, Select } from '@/design';
import type { HierarchyIndex } from '@/shared/hierarchy';

/** What the form holds: the radio choice and, for a pinned meter, the device id ('' while none is picked). */
export interface DemandSourceValue {
  mode: 'sum' | 'meter';
  deviceId: string;
}

export const SUM_SOURCE: DemandSourceValue = { mode: 'sum', deviceId: '' };

export const toDemandSource = (v: DemandSourceValue): DemandSource =>
  v.mode === 'meter' ? { mode: 'meter', deviceId: v.deviceId } : { mode: 'sum' };

/** Reads `doc.source` back (absent means sum). */
export function fromDocSource(doc: Record<string, unknown> | undefined): DemandSourceValue {
  const s = doc?.['source'] as Partial<DemandSource> | undefined;
  return s?.mode === 'meter' && 'deviceId' in s && typeof s.deviceId === 'string'
    ? { mode: 'meter', deviceId: s.deviceId }
    : SUM_SOURCE;
}

export const sameSource = (a: DemandSourceValue, b: DemandSourceValue) =>
  a.mode === b.mode && (a.mode === 'sum' || a.deviceId === b.deviceId);

/** Live (non-retired) meters at or below `nodeId` (the whole site for null), by node name. */
export function meterChoices(
  index: HierarchyIndex | null,
  nodeId: string | null,
): { deviceId: string; name: string }[] {
  if (!index) return [];
  const start = nodeId ?? index.root?.id ?? null;
  if (!start) return [];
  const out = new Map<string, string>();
  const walk = (n: HierarchyNode) => {
    if (n.deviceId && !index.retiredDeviceIds.has(n.deviceId)) out.set(n.deviceId, n.name);
    for (const c of index.children.get(n.id) ?? []) walk(c);
  };
  const root = index.byId.get(start);
  if (root) walk(root);
  return [...out].map(([deviceId, name]) => ({ deviceId, name }));
}

/**
 * "Demand source" of a demand (MDI) rule: sum every incomer (default) or pin one meter. The picker lists live
 * meters under the rule's node only; a meter pinned earlier that no longer qualifies stays visible, marked.
 */
export function DemandSourceField({
  value,
  onChange,
  index,
  nodeId,
  disabled,
  error,
}: {
  value: DemandSourceValue;
  onChange: (v: DemandSourceValue) => void;
  index: HierarchyIndex | null;
  nodeId: string | null;
  disabled?: boolean;
  /** The API's 400 message, shown on this field. */
  error?: string;
}) {
  const name = useId();
  const choices = useMemo(() => meterChoices(index, nodeId), [index, nodeId]);
  const listed = choices.some((c) => c.deviceId === value.deviceId);
  const stale = value.mode === 'meter' && value.deviceId !== '' && !listed;
  const errId = `${name}-err`;
  return (
    <fieldset
      className="m-0 grid min-w-0 gap-2 border-0 p-0"
      aria-describedby={error ? errId : undefined}
    >
      <legend className="p-0 text-xs font-semibold text-muted">Demand source</legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          name={name}
          checked={value.mode === 'sum'}
          disabled={disabled}
          onChange={() => onChange({ ...value, mode: 'sum' })}
          className="h-4 w-4 accent-[var(--brand)]"
        />
        Sum all incomers
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          name={name}
          checked={value.mode === 'meter'}
          disabled={disabled}
          onChange={() => onChange({ ...value, mode: 'meter' })}
          className="h-4 w-4 accent-[var(--brand)]"
        />
        Specific meter
      </label>
      {value.mode === 'meter' && (
        <Field
          label="Meter"
          hint={
            choices.length === 0
              ? 'No live meter under this node.'
              : 'Only this meter is read; the rule does not fall back to the sum.'
          }
        >
          <Select
            value={value.deviceId}
            disabled={disabled}
            onChange={(e) => onChange({ mode: 'meter', deviceId: e.target.value })}
          >
            <option value="">Choose a meter</option>
            {stale && (
              <option value={value.deviceId} disabled>
                {index?.deviceNames.get(value.deviceId) ?? value.deviceId} (not available)
              </option>
            )}
            {choices.map((c) => (
              <option key={c.deviceId} value={c.deviceId}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {error && (
        <span id={errId} role="alert" className="q-err">
          {error}
        </span>
      )}
    </fieldset>
  );
}
