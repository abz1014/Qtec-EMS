import type { ComponentType, LazyExoticComponent } from 'react';
import { Suspense } from 'react';
import { useLocation } from 'react-router-dom';
import { RouteSkeleton } from '@/design';
import { lazyPage } from '@/shared/lazy';
import { parseV2Route } from './librarySpec';

const DashboardEntry = lazyPage(
  () => import('@/features/dashboards/v2/DashboardEntry'),
  'DashboardEntry',
);
const OneLineEntry = lazyPage(() => import('@/features/diagrams/v2/OneLineEntry'), 'OneLineEntry');
const MeterListEntry = lazyPage(
  () => import('@/features/diagrams/v2/MeterListEntry'),
  'MeterListEntry',
);
const DeviceEntry = lazyPage(() => import('@/features/diagrams/v2/DeviceEntry'), 'DeviceEntry');
const CommsEntry = lazyPage(() => import('@/features/diagrams/v2/CommsEntry'), 'CommsEntry');
const TrendsEntry = lazyPage(() => import('@/features/trends/v2/TrendsEntry'), 'TrendsEntry');
const AlarmsEntry = lazyPage(() => import('@/features/alarms/v2/AlarmsEntry'), 'AlarmsEntry');
const ReportsEntry = lazyPage(() => import('@/features/reports/v2/ReportsEntry'), 'ReportsEntry');
const SavedReportsEntry = lazyPage(
  () => import('@/features/reports/v2/SavedReportsEntry'),
  'SavedReportsEntry',
);
const WhatsNewEntry = lazyPage(() => import('@/features/whats-new/WhatsNewEntry'), 'WhatsNewEntry');
const SetupHomeEntry = lazyPage(
  () => import('@/features/setup/v2/SetupHomeEntry'),
  'SetupHomeEntry',
);
const AuditEntry = lazyPage(() => import('@/features/setup/v2/AuditEntry'), 'AuditEntry');
const TariffEntry = lazyPage(() => import('@/features/setup/v2/TariffEntry'), 'TariffEntry');
const ProductionDayEntry = lazyPage(
  () => import('@/features/setup/v2/ProductionDayEntry'),
  'ProductionDayEntry',
);
const BillEntry = lazyPage(() => import('@/features/setup/v2/BillEntry'), 'BillEntry');
const WeatherEntry = lazyPage(() => import('@/features/setup/v2/WeatherEntry'), 'WeatherEntry');

const HeldEnergyEntry = lazyPage(
  () => import('@/features/setup/v2/HeldEnergyEntry'),
  'HeldEnergyEntry',
);

const HierarchyEntry = lazyPage(
  () => import('@/features/setup/v2/HierarchyEntry'),
  'HierarchyEntry',
);
const SettingsEntry = lazyPage(() => import('@/features/setup/v2/SettingsEntry'), 'SettingsEntry');
const UsersEntry = lazyPage(() => import('@/features/setup/v2/UsersEntry'), 'UsersEntry');
const AlarmRulesEntry = lazyPage(
  () => import('@/features/setup/v2/AlarmRulesEntry'),
  'AlarmRulesEntry',
);
const SecurityEntry = lazyPage(
  () => import('@/features/setup/security/SecurityEntry'),
  'SecurityEntry',
);
const KpiInputsEntry = lazyPage(
  () => import('@/features/setup/kpi-inputs/KpiInputsEntry'),
  'KpiInputsEntry',
);
const AccountEntry = lazyPage(() => import('@/features/account/AccountEntry'), 'AccountEntry');

type Entry = LazyExoticComponent<ComponentType>;

/**
 * The v2 page entry of a path (scaffold X2.0 owns this table; each entry file belongs to the task named
 * in its header). Null when the path has no redesign page.
 */
export function entryForPath(pathname: string): Entry | null {
  if (/^\/setup\/?$/.test(pathname)) return SetupHomeEntry;
  if (/^\/setup\/hierarchy\/?$/.test(pathname)) return HierarchyEntry;
  if (/^\/setup\/settings\/?$/.test(pathname)) return SettingsEntry;
  if (/^\/setup\/users\/?$/.test(pathname)) return UsersEntry;
  if (/^\/setup\/held-energy\/?$/.test(pathname)) return HeldEnergyEntry;
  if (/^\/setup\/alarms\/?$/.test(pathname)) return AlarmRulesEntry;
  if (/^\/setup\/security\/?$/.test(pathname)) return SecurityEntry;
  if (/^\/setup\/kpi-inputs\/?$/.test(pathname)) return KpiInputsEntry;
  if (/^\/account\/?$/.test(pathname)) return AccountEntry;
  if (/^\/setup\/audit\/?$/.test(pathname)) return AuditEntry;
  if (/^\/setup\/tariff\/?$/.test(pathname)) return TariffEntry;
  if (/^\/setup\/utility-connection\/?$/.test(pathname)) return BillEntry;
  if (/^\/setup\/weather\/?$/.test(pathname)) return WeatherEntry;
  if (/^\/setup\/production-day\/?$/.test(pathname)) return ProductionDayEntry;
  const r = parseV2Route(pathname);
  if (!r) return null;
  switch (r.tab) {
    case 'dashboards':
      return DashboardEntry;
    case 'diagrams':
      if (r.id === 'one-line') return OneLineEntry;
      if (r.id === 'meter-list') return MeterListEntry;
      if (r.id === 'device') return DeviceEntry;
      if (r.id === 'comms') return CommsEntry;
      return null;
    case 'trends':
      return TrendsEntry;
    case 'alarms':
      return AlarmsEntry;
    case 'reports':
      return ReportsEntry;
    case 'saved-reports':
      return SavedReportsEntry;
    case 'whats-new':
      return WhatsNewEntry;
    default:
      return null;
  }
}

/** Renders the v2 entry for the current path. */
export function V2Entry() {
  const { pathname } = useLocation();
  const Entry = entryForPath(pathname);
  if (!Entry) return null;
  return (
    <Suspense fallback={<RouteSkeleton />}>
      <Entry />
    </Suspense>
  );
}
