import { json, type MockHandler } from './types';

export const healthHandler: MockHandler = ({ path }) => {
  if (path === '/health') return json({ status: 'ok', mock: true });
  if (path === '/data-health')
    return json({ pct: 98.4, goodSlots: 14170, expectedSlots: 14400, devices: [] });
  return undefined;
};
