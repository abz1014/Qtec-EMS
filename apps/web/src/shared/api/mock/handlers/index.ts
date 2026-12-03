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
import type { MockHandler } from './types';

/** Single registration list: add a domain handler file and list it here. First non-undefined answer wins. */
export const mockHandlers: readonly MockHandler[] = [
  authHandler, // first: answers /auth and /users, and 401s everything else while signed out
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
];
