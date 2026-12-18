/** Site time is Asia/Karachi: UTC+5 all year, no DST, so fixed-offset arithmetic is exact. */
export const SITE_TIMEZONE = "Asia/Karachi";
export const SITE_OFFSET_MS = 5 * 3_600_000;

/** Site-local calendar parts of an instant. wd: 0 = Sunday. */
export function siteParts(ms: number) {
  const d = new Date(ms + SITE_OFFSET_MS);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth(),
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    wd: d.getUTCDay(),
  };
}
