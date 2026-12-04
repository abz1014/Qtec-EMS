import type { MockHandler } from '../../../handlers/types';
import { sessionHandler } from './session';
import { hierarchyHandler } from './hierarchy';
import { devicesHandler } from './devices';
import { overviewHandler } from './overview';
import { sitesHandler } from './sites';
import { settingsHandler } from './settings';
import { energyHandler } from './energy';
import { balanceHandler } from './balance';
import { healthHandler } from './health';
import { eventsHandler } from './events';
import { alarmsHandler } from './alarms';
import { costHandler } from './cost';
import { weatherHandler } from './weather';
import { trendsHandler } from './trends';

export { fixtureLiveSource } from './live';

/**
 * Fixture-mode handler list (scaffold X1.0 owns this file; each stub file below is owned by the task named).
 * Registered right after the auth handler when `isFixtureMode()`. First non-undefined answer wins.
 *   FX1: session, hierarchy, devices, overview, sites, settings, live
 *   FX2: energy, balance, health, events, alarms, cost, weather, trends
 */
export const mockupFixtureHandlers: MockHandler[] = [
  sessionHandler,
  hierarchyHandler,
  devicesHandler,
  overviewHandler,
  sitesHandler,
  settingsHandler,
  energyHandler,
  balanceHandler,
  healthHandler,
  eventsHandler,
  alarmsHandler,
  costHandler,
  weatherHandler,
  trendsHandler,
];
