import { json, type MockHandler } from './types';

export const healthHandler: MockHandler = ({ path, url }) => {
  if (path === '/health') return json({ status: 'ok', mock: true });
  if (path === '/data-health') {
    const nodeId = url.searchParams.get('nodeId');
    // A node id containing "empty" mimics a node with no devices (pct null with a reason).
    if (nodeId?.includes('empty'))
      return json({
        pct: null,
        goodSlots: 0,
        expectedSlots: 0,
        devices: [],
        reason: `node "${nodeId}" has no devices below it`,
      });
    return json({ pct: 98.4, goodSlots: 14170, expectedSlots: 14400, devices: [] });
  }
  return undefined;
};
