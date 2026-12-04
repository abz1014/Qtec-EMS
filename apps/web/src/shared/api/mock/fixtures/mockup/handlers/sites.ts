import { json, type MockHandler } from '../../../handlers/types';
import { FIXTURE_SITE_ID, FIXTURE_SITE_NAME, FIXTURE_TIMEZONE } from './topology';

/** Fixture-mode GET /sites (owner: FX1): the mockup's one site. */
export const sitesHandler: MockHandler = ({ path }) =>
  path === '/sites'
    ? json([{ id: FIXTURE_SITE_ID, name: FIXTURE_SITE_NAME, timezone: FIXTURE_TIMEZONE }])
    : undefined;
