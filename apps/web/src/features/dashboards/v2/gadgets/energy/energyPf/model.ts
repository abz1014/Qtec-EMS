/** Power factor from active and reactive energy (mockup `pf`): kWh / sqrt(kWh² + kvarh²); null without both, for negative kWh (export) or when both are 0. */
export function pfOf(kwh: number | null, kvarh: number | null): number | null {
  if (kwh === null || kvarh === null || kwh < 0 || (kwh === 0 && kvarh === 0)) return null;
  return kwh / Math.sqrt(kwh * kwh + kvarh * kvarh);
}

/** Power factor series, 3 decimals, parallel to the energy series. */
export function pfSeries(
  kwh: Array<number | null>,
  kvarh: Array<number | null>,
): Array<number | null> {
  return kwh.map((v, i) => {
    const pf = pfOf(v, kvarh[i] ?? null);
    return pf === null ? null : +pf.toFixed(3);
  });
}

/**
 * True when the same meters measure both tags. Power factor over different sets would divide one meter group's
 * kWh by another's kvarh, so the series is null (with a note) when they differ.
 */
export function sameMeasured(
  kwh: ReadonlyArray<{ measured: boolean }>,
  kvarh: ReadonlyArray<{ measured: boolean }>,
): boolean {
  return kwh.length === kvarh.length && kwh.every((d, i) => d.measured === kvarh[i]!.measured);
}
