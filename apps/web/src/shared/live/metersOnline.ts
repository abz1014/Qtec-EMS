/** "11/12": online meters out of all the meters counted. */
export const onlineFraction = (online: number, total: number): string => `${online}/${total}`;

/** The one wording of the meters-online count on every tile that shows it (owner answers 23 and D5). */
export const metersOnlineText = (online: number, total: number): string =>
  `Meters online ${onlineFraction(online, total)}`;
