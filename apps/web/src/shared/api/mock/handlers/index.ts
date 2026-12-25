import { alarmsHandler } from './alarms';
import { auditHandler } from './audit';
import { deviceExtHandler } from './devices-ext';
import { authHandler } from './auth';
import { devicesHandler } from './devices';
import { energyGuardHandler } from './energyGuard';
import { energyHandler } from './energy';
import { eventsHandler } from './events';
import { incidentsHandler } from './incidents';
import { topologyHandler } from './topology';
import { hierarchyHandler } from './hierarchy';
import { healthHandler } from './health';
import { libraryHandler } from './library';
import { sitesHandler } from './sites';
import { overviewHandler } from './overview';
import { balanceHandler } from './balance';
import { billingHandler } from './billing';
import { demandHandler } from './demand';
import { securityHandler } from './security';
import { settingsHandler } from './settings';
import { productionCalendarHandler } from './productionCalendar';
import { costHandler } from './cost';
import { reportsHandler } from './reports';
import { kpiHandler } from './kpi';
import { trendsHandler } from './trends';
import { weatherHandler } from './weather';
import { isFixtureMode } from '../fixtureMode';
import { mockupFixtureHandlers } from '../fixtures/mockup/handlers';
import type { MockHandler } from './types';

/**
 * Single registration list (scaffold X1.0 owns this file; request additions under "Follow-ups for the
 * scaffold owner"). First non-undefined answer wins. Stub owners, wave 1:
 *   handlers/trends.ts: A1    handlers/cost.ts: K1    handlers/weather.ts: W1
 *   fixtures/mockup/handlers/{session,hierarchy,devices,overview,sites,settings,live}.ts: FX1
 *   fixtures/mockup/handlers/{energy,balance,health,events,alarms,cost,weather,trends}.ts: FX2
 * Stub owners, wave 2 (scaffold X2.0 keeps this file):
 *   handlers/devices-ext.ts: B3.2
 *   handlers/audit.ts: R1b    handlers/library.ts: D5 (X2.0 wrote the system items)
 *   handlers/alarms.ts: L1
 *   fixtures/mockup/handlers/w2/{d1,d2,d3,d4,g1,g2,t1,l1,r1a}.ts: the task of the same name
 * Stub owners, wave 3 (scaffold X3.S keeps this file):
 *   handlers/incidents.ts: B2.3    handlers/topology.ts: G3a
 * Stub owners, wave 4 (B4.3b):
 *   handlers/security.ts: B4.3b (GET/PUT /settings/security, saved in sessionStorage)
 * Stub owners, wave 5:
 *   handlers/reports.ts: B5.6a (the report engine's preview, built from the web sample bodies)
 *   handlers/kpi.ts: B5.7a (KPI inputs, kept in localStorage)
 *   handlers/billing.ts: F-4 (utility connections and bill dates)
 * In fixture mode (?fixture=mockup, mock builds only) the fixture handlers answer first, after auth.
 */
export const mockHandlers: readonly MockHandler[] = [
  authHandler, // first: answers /auth and /users, and 401s everything else while signed out
  ...(isFixtureMode() ? mockupFixtureHandlers : []),
  deviceExtHandler, // before devicesHandler: /devices/:id/settings
  auditHandler,
  overviewHandler,
  devicesHandler,
  healthHandler,
  energyGuardHandler,
  energyHandler,
  eventsHandler,
  alarmsHandler,
  incidentsHandler,
  topologyHandler,
  hierarchyHandler,
  libraryHandler,
  balanceHandler,
  demandHandler,
  settingsHandler,
  billingHandler,
  productionCalendarHandler,
  securityHandler,
  sitesHandler,
  trendsHandler,
  costHandler,
  reportsHandler,
  kpiHandler,
  weatherHandler,
];
