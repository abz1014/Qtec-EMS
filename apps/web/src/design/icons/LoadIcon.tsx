import { HIERARCHY_ICONS, type HierarchyIcon } from '@qtech-ems/contracts';
import { SldSymbol } from './SldSymbol';

/** Falls back to `generic` for a missing or unknown icon key. */
export function resolveLoadIcon(icon: string | null | undefined): HierarchyIcon {
  return (HIERARCHY_ICONS as readonly string[]).includes(icon ?? '')
    ? (icon as HierarchyIcon)
    : 'generic';
}

export interface LoadIconProps {
  icon?: string | null;
  size?: number;
  off?: boolean;
  title?: string;
  className?: string;
}

/** Load icon of a hierarchy node (motor, process, fan, pump, lighting, building, generic). */
export function LoadIcon({ icon, ...rest }: LoadIconProps) {
  return <SldSymbol name={resolveLoadIcon(icon)} {...rest} />;
}
