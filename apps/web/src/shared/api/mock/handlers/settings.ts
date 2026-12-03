import { json, notFound, type MockHandler } from './types';

/** `?mdi=off` in the page URL shows a site whose contract MDI was never set; otherwise it is 750 kW. */
const mdiOff = () =>
  typeof location !== 'undefined' && new URLSearchParams(location.search).get('mdi') === 'off';

export const settingsHandler: MockHandler = ({ path, method }) => {
  const m = /^\/settings\/site\/([^/]+)$/.exec(path);
  if (!m || method !== 'GET') return undefined;
  const siteId = decodeURIComponent(m[1]!);
  if (siteId !== 'site1') return notFound(`site "${siteId}" not found`);
  return json({
    siteId,
    contractMdiKw: mdiOff() ? null : 750,
    emissionFactorKgPerKwh: null,
  });
};
