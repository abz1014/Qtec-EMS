import { json, type MockHandler } from './types';

/** GET /sites: one demo site, the same id the mock hierarchy uses. */
export const sitesHandler: MockHandler = ({ path }) =>
  path === '/sites'
    ? json([{ id: 'site1', name: 'Demo Plant', timezone: 'Asia/Karachi' }])
    : undefined;
