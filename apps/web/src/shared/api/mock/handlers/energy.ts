import * as history from '../history';
import { json, type MockHandler } from './types';

export const energyHandler: MockHandler = ({ path, url }) => {
  if (path !== '/energy') return undefined;
  const r = history.energy(url.searchParams);
  return 'error' in r
    ? json({ statusCode: 400, error: 'Bad Request', message: r.error }, 400)
    : json(r);
};
