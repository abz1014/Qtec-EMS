import { authHandler } from './auth';
import { devicesHandler } from './devices';
import { energyHandler } from './energy';
import { eventsHandler } from './events';
import { hierarchyHandler } from './hierarchy';
import { healthHandler } from './health';
import { settingsHandler } from './settings';
import { sitesHandler } from './sites';
import { overviewHandler } from './overview';
import type { MockHandler } from './types';

/** Single registration list: add a domain handler file and list it here. First non-undefined answer wins. */
export const mockHandlers: readonly MockHandler[] = [
  authHandler, // first: answers /auth and /users, and 401s everything else while signed out
  overviewHandler,
  devicesHandler,
  healthHandler,
  energyHandler,
  eventsHandler,
  hierarchyHandler,
  sitesHandler,
  settingsHandler,
];
