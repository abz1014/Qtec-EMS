import { alarmsHandler } from './alarms';
import { auditHandler } from './audit';
import { authHandler } from './auth';
import { devicesHandler } from './devices';
import { deviceExtHandler } from './devices-ext';
import { energyHandler } from './energy';
import { eventsHandler } from './events';
import { hierarchyHandler } from './hierarchy';
import { healthHandler } from './health';
import { libraryHandler } from './library';
import { sitesHandler } from './sites';
import { overviewHandler } from './overview';
import { balanceHandler } from './balance';
import { settingsHandler } from './settings';
import { costHandler } from './cost';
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
 *   handlers/devices-ext.ts: B3.2 (file and registration come with PR #139, no stub here)
 *   handlers/audit.ts: R1b    handlers/library.ts: D5 (X2.0 wrote the system items)
 *   handlers/alarms.ts: L1
 *   fixtures/mockup/handlers/w2/{d1,d2,d3,d4,g1,g2,t1,l1,r1a}.ts: the task of the same name
 * In fixture mode (?fixture=mockup, mock builds only) the fixture handlers answer first, after auth.
 */
export const mockHandlers: readonly MockHandler[] = [
  authHandler, // first: answers /auth and /users, and 401s everything else while signed out
  ...(isFixtureMode() ? mockupFixtureHandlers : []),
  deviceExtHandler, // B3.2: /devices/:id/settings (registered by G2, which reads it)
  auditHandler,
  overviewHandler,
  devicesHandler,
  healthHandler,
  energyHandler,
  eventsHandler,
  alarmsHandler,
  hierarchyHandler,
  libraryHandler,
  balanceHandler,
  settingsHandler,
  sitesHandler,
  trendsHandler,
  costHandler,
  weatherHandler,
];
