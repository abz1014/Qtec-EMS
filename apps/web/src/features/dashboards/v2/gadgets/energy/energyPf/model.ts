/** Power factor from active and reactive energy (mockup `pf`): kWh / sqrt(kWh² + kvarh²); null without both or when both are 0. */
export function pfOf(kwh: number | null, kvarh: number | null): number | null {
  if (kwh === null || kvarh === null || (kwh === 0 && kvarh === 0)) return null;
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
