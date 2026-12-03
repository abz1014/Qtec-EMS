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
