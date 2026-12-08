import type { HierarchyIndex } from '@/shared/hierarchy';
import { meterChoices } from './DemandSource';
import type { RuleForm } from './ruleDocForm';

/** Device ids the rule form's scope covers (live meters only: a retired meter is never evaluated). */
export function scopeDeviceIds(f: RuleForm, index: HierarchyIndex | null): string[] {
  if (!index) return f.scopeKind === 'devices' ? f.scopeDeviceIds : [];
  if (f.scopeKind === 'all') return meterChoices(index, null).map((c) => c.deviceId);
  if (f.scopeKind === 'devices')
    return f.scopeDeviceIds.filter((id) => !index.retiredDeviceIds.has(id));
  if (f.scopeNodeId === '') return [];
  if (f.includeDescendants) return meterChoices(index, f.scopeNodeId).map((c) => c.deviceId);
  const own = index.byId.get(f.scopeNodeId)?.deviceId;
  return own && !index.retiredDeviceIds.has(own) ? [own] : [];
}
