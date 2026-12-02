import { json, type MockHandler } from './types';

export const healthHandler: MockHandler = ({ path }) =>
  path === '/health' ? json({ status: 'ok', mock: true }) : undefined;
