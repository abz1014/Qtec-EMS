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

export interface MeterChoice {
  deviceId: string;
  /** Name shown in the picker: the meter name, with its parent path added when another meter has the same name. */
  name: string;
  /** Not placed in the tree (only offered on whole-site rules, which accept any live device). */
  unassigned: boolean;
}

/** Names of the ancestors of a node below the site root, joined with " / " (the site name when it hangs on the root). */
function parentPath(index: HierarchyIndex, n: HierarchyNode): string {
  const chain: HierarchyNode[] = [];
  for (let p = n.parentId ? index.byId.get(n.parentId) : undefined; p;) {
    chain.unshift(p);
    p = p.parentId ? index.byId.get(p.parentId) : undefined;
  }
  const below = chain.filter((x) => x.parentId !== null);
  return (below.length > 0 ? below : chain).map((x) => x.name).join(' / ');
}

/**
 * Live (non-retired) meters at or below `nodeId`. For the whole site (null) the unplaced live devices are listed
 * too, as the API accepts a pin to any live device of the site. Meters that share a name show their parent path, and the device id when the path matches too.
 */
export function meterChoices(index: HierarchyIndex | null, nodeId: string | null): MeterChoice[] {
  if (!index) return [];
  const start = nodeId ?? index.root?.id ?? null;
  const out = new Map<string, { name: string; path: string; unassigned: boolean }>();
  const walk = (n: HierarchyNode) => {
    if (n.deviceId && !index.retiredDeviceIds.has(n.deviceId))
      out.set(n.deviceId, { name: n.name, path: parentPath(index, n), unassigned: false });
    for (const c of index.children.get(n.id) ?? []) walk(c);
  };
  const root = start ? index.byId.get(start) : undefined;
  if (root) walk(root);
  if (nodeId === null)
    for (const d of index.unassigned)
      if (!out.has(d.id)) out.set(d.id, { name: d.name, path: '', unassigned: true });
  const named = [...out].map(([deviceId, v]) => ({
    deviceId,
    unassigned: v.unassigned,
    name: v.name,
    path: v.path,
  }));
  const tally = (label: (c: (typeof named)[number]) => string) => {
    const n = new Map<string, number>();
    for (const c of named) n.set(label(c), (n.get(label(c)) ?? 0) + 1);
    return n;
  };
  // Same name: add the parent path; still the same (same name and path): the device id tells them apart.
  const byName = tally((c) => c.name);
  const withPath = (c: (typeof named)[number]) =>
    (byName.get(c.name) ?? 0) > 1 && c.path !== '' ? `${c.name} (${c.path})` : c.name;
  const byPath = tally(withPath);
  return named.map((c) => ({
    deviceId: c.deviceId,
    unassigned: c.unassigned,
    name: (byPath.get(withPath(c)) ?? 0) > 1 ? `${withPath(c)} [${c.deviceId}]` : withPath(c),
  }));
}

/**
 * "Demand source" of a demand (MDI) rule: sum every incomer (default) or pin one meter. The picker lists live
 * meters under the rule's node (a whole-site rule also lists unplaced meters, as "Unassigned"); a meter pinned earlier that no longer qualifies stays visible, marked.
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
  return (
    <fieldset className="m-0 grid min-w-0 gap-2 border-0 p-0">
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
          label="Meter or device"
          error={error}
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
            {choices
              .filter((c) => !c.unassigned)
              .map((c) => (
                <option key={c.deviceId} value={c.deviceId}>
                  {c.name}
                </option>
              ))}
            {choices.some((c) => c.unassigned) && (
              <optgroup label="Unassigned">
                {choices
                  .filter((c) => c.unassigned)
                  .map((c) => (
                    <option key={c.deviceId} value={c.deviceId}>
                      {c.name}
                    </option>
                  ))}
              </optgroup>
            )}
          </Select>
        </Field>
      )}
    </fieldset>
  );
}
