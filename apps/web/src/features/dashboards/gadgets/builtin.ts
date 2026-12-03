import { carbonGadget } from './Carbon';
import { demandMdiGadget } from './DemandMdi';
import { deviceStatusGadget } from './DeviceStatus';
import { energyBalanceGadget } from './EnergyBalance';
import { energyKpiGadget } from './EnergyKpi';
import { fleetHealthGadget } from './FleetHealth';
import { powerFactorGadget } from './PowerFactor';
import { heatmapGadget } from './Heatmap';
import { kpiGadget } from './Kpi';
import { lineProfileGadget } from './LineProfile';
import { periodCompareGadget } from './PeriodCompare';
import { rankingGadget } from './Ranking';
import { recentEventsGadget } from './RecentEvents';
import { registerGadget } from './registry';

/** The built-in gadget types (DOC-003 A13). Importing this module registers them. */
export const BUILTIN_GADGETS = [
  kpiGadget,
  periodCompareGadget,
  rankingGadget,
  heatmapGadget,
  lineProfileGadget,
  recentEventsGadget,
  deviceStatusGadget,
  energyKpiGadget,
  demandMdiGadget,
  powerFactorGadget,
  fleetHealthGadget,
  energyBalanceGadget,
  carbonGadget,
];
BUILTIN_GADGETS.forEach(registerGadget);
