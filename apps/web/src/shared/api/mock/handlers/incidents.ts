import type { IncidentListResponse } from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from './types';

// Owner: B2.3. GET /incidents and GET /incidents/:id; the scaffold answers an empty list and 404.
export const incidentsHandler: MockHandler = ({ path, method }) => {
  if (method !== 'GET') return undefined;
  if (path === '/incidents') {
    const body: IncidentListResponse = { items: [], nextCursor: null };
    return json(body);
  }
  if (/^\/incidents\/[^/]+$/.test(path)) return notFound('Incident not found');
  return undefined;
};
