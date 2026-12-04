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

import { d1Handler } from './w2/d1';
import { d2Handler } from './w2/d2';
import { d3Handler } from './w2/d3';
import { d4Handler } from './w2/d4';
import { g1Handler } from './w2/g1';
import { g2Handler } from './w2/g2';
import { t1Handler } from './w2/t1';
import { l1Handler } from './w2/l1';
import { r1aHandler } from './w2/r1a';

export { fixtureLiveSource } from './live';

/**
 * Fixture-mode handler list (scaffold X1.0 owns this file; each stub file below is owned by the task named).
 * Registered right after the auth handler when `isFixtureMode()`. First non-undefined answer wins.
 *   FX1: session, hierarchy, devices, overview, sites, settings, live
 *   FX2: energy, balance, health, events, alarms, cost, weather, trends
 * Wave 2 override slots (w2/*.ts, X2.0 stubs, one per task) answer first so a page task can override any FX
 * handler without editing FX files. This holds whether or not FX2's handler bodies have landed:
 *   w2/d1: D1  w2/d2: D2  w2/d3: D3  w2/d4: D4  w2/g1: G1  w2/g2: G2  w2/t1: T1  w2/l1: L1  w2/r1a: R1a
 */
export const mockupFixtureHandlers: MockHandler[] = [
  d1Handler,
  d2Handler,
  d3Handler,
  d4Handler,
  g1Handler,
  g2Handler,
  t1Handler,
  l1Handler,
  r1aHandler,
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
