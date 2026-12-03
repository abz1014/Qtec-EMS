import { devicesHandler } from './devices';
import { energyHandler } from './energy';
import { eventsHandler } from './events';
import { hierarchyHandler } from './hierarchy';
import { healthHandler } from './health';
import { libraryHandler } from './library';
import { sitesHandler } from './sites';
import { overviewHandler } from './overview';
import type { MockHandler } from './types';

/** Single registration list: add a domain handler file and list it here. First non-undefined answer wins. */
export const mockHandlers: readonly MockHandler[] = [
  overviewHandler,
  devicesHandler,
  healthHandler,
  energyHandler,
  eventsHandler,
  hierarchyHandler,
  libraryHandler,
  sitesHandler,
];
