import type { Permission } from '@qtech-ems/contracts';
import {
  Activity,
  BellRing,
  Bookmark,
  FileText,
  LayoutDashboard,
  Network,
  Settings,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

/** The seven activities (H1). Active state matches by path prefix. Add a screen here and in routes.tsx. */
export const NAV: NavItem[] = [
  { to: '/dashboards', label: 'Dashboards', icon: LayoutDashboard },
  { to: '/diagrams', label: 'Diagrams', icon: Network },
  { to: '/trends', label: 'Trends', icon: Activity },
  { to: '/alarms', label: 'Alarms', icon: BellRing },
  { to: '/reports', label: 'Reports', icon: FileText },
  { to: '/saved-reports', label: 'Saved Reports', icon: Bookmark },
  { to: '/setup', label: 'Setup', icon: Settings },
];

/** Setup sub-pages added in wave 2 (audit, tariff, weather), shown in the v1 Setup sub-nav; gated like their routes. */
export const SETUP_NAV: { to: string; label: string; permission: Permission }[] = [
  { to: '/setup/audit', label: 'Audit', permission: 'audit.read' },
  { to: '/setup/tariff', label: 'Tariff', permission: 'data.read' },
  { to: '/setup/production-day', label: 'Production day', permission: 'data.read' },
  { to: '/setup/weather', label: 'Weather', permission: 'data.read' },
  { to: '/setup/held-energy', label: 'Held readings', permission: 'data.read' },
];
