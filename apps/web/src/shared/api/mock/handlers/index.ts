import { alarmsHandler } from './alarms';
import { authHandler } from './auth';
import { devicesHandler } from './devices';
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
 * In fixture mode (?fixture=mockup, mock builds only) the fixture handlers answer first, after auth.
 */
export const mockHandlers: readonly MockHandler[] = [
  authHandler, // first: answers /auth and /users, and 401s everything else while signed out
  ...(isFixtureMode() ? mockupFixtureHandlers : []),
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
