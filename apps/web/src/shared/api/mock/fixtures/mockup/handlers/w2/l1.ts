import {
  createAlarmsV2Handler,
  fixtureAlarmsSource,
  fixtureEvents,
} from '../../../../handlers/alarms';
import { json, type MockHandler } from '../../../../handlers/types';
import { getMockupData } from '../../demo-data';
import { fixtureHierarchyDoc } from '../topology';

/**
 * Fixture-mode override (L1): the v2 alarm API (`GET /alarms?view=`, counts, detail, ack) and the system
 * events feed over the mockup's alarm data. Answers before the FX1/FX2 handlers.
 */
const v2 = createAlarmsV2Handler(fixtureAlarmsSource(getMockupData(), fixtureHierarchyDoc()), true);

export const l1Handler: MockHandler = (ctx) => {
  if (ctx.path === '/events' && ctx.method === 'GET')
    return json({ items: fixtureEvents(getMockupData()), nextCursor: null });
  return v2(ctx);
};
