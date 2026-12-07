import { emptyDeviceSettings } from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from '../../../../handlers/types';
import { getMockupData } from '../../demo-data';

/**
 * Fixture-mode override slot of G2 (answers before the FX1/FX2 handlers; `undefined` passes a request on).
 * `GET /devices/:id/settings` (B3.2): the demo meters have no nameplate values saved, so the device page
 * shows "Set rated current to see % load".
 */
export const g2Handler: MockHandler = ({ path, method }) => {
  const m = /^\/devices\/([^/]+)\/settings$/.exec(path);
  if (!m || method !== 'GET') return undefined;
  const id = decodeURIComponent(m[1]!);
  if (!getMockupData().node(id)?.meter) return notFound('unknown device');
  return json(emptyDeviceSettings(id));
};
