import { json, type MockHandler } from './types';

/** GET /sites: a single demo site (the mock has no hierarchy; real sites come from the API). */
export const sitesHandler: MockHandler = ({ path }) =>
  path === '/sites'
    ? json([{ id: 'site-1', name: 'Demo site', timezone: 'Asia/Karachi' }])
    : undefined;
