/** Short name and unit of every value of a settings change, for the audit log. */
const SETTING: Record<string, [string, string]> = {
  contractMdiKw: ['Contract maximum demand', 'kW'],
  emissionFactorKgPerKwh: ['Emission factor', 'kg CO2 per kWh'],
  demandIntervalMin: ['Demand interval', 'minutes'],
  demandMethod: ['Demand method', ''],
  vlnNominalV: ['Nominal phase voltage', 'V'],
  vllNominalV: ['Nominal line voltage', 'V'],
  voltageWarnPct: ['Voltage warning', '%'],
  voltageAlarmPct: ['Voltage alarm', '%'],
  vUnbalanceAlarmPct: ['Voltage unbalance alarm', '%'],
  thdVWarnPct: ['Voltage THD warning', '%'],
  thdVAlarmPct: ['Voltage THD alarm', '%'],
  freqNominalHz: ['Nominal frequency', 'Hz'],
  freqWarnHz: ['Frequency warning', 'Hz'],
  freqAlarmHz: ['Frequency alarm', 'Hz'],
  iUnbalanceAlarmPct: ['Current unbalance alarm', '%'],
  pfWarnMin: ['Power factor warning', ''],
  pfAlarmMin: ['Power factor alarm', ''],
  mdiWarnPct: ['Demand warning', '%'],
  mdiAlarmPct: ['Demand alarm', '%'],
};

/** "Voltage warning: not set -> 5 %", one line per value; null for any other detail (shown as stored). */
export function settingsChanges(detail: unknown): string | null {
  const d = detail as Record<string, unknown> | null;
  const was = d?.['previous'] as Record<string, unknown> | undefined;
  if (!was || typeof was !== 'object') return null;
  // `via` says who wrote it (the admin command); it is not a setting
  const keys = Object.keys(d!).filter((k) => k !== 'previous' && k !== 'via');
  if (keys.length === 0 || keys.some((k) => !(k in SETTING) || !(k in was))) return null;
  return keys
    .map((k) => {
      const [name, unit] = SETTING[k]!;
      const show = (v: unknown) =>
        v === null || v === undefined ? 'not set' : `${String(v)}${unit ? ` ${unit}` : ''}`;
      return `${name}: ${show(was[k])} -> ${show(d![k])}`;
    })
    .join('\n');
}
