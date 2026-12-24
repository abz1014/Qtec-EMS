import { onlineFraction } from '@qtech-ems/contracts';

export { onlineFraction };

/** The one wording of the meters-online count on every tile that shows it (owner answers 23 and D5). */
export const metersOnlineText = (online: number, total: number): string =>
  `Meters online ${onlineFraction(online, total)}`;
