import {
  isTariffConfigured,
  TARIFF_CURRENCY,
  TARIFF_RATE_MAX,
  TARIFF_SCHEMA_VERSION,
  TariffDocSchema,
  type TariffDoc,
} from '@qtech-ems/contracts';

export type RateKey = 'peak' | 'offPeak' | 'mdi' | 'fixed';

/** Form state: every field is the text the user typed (blank rate = not set). */
export interface TariffForm {
  windows: { start: string; end: string }[];
  peak: string;
  offPeak: string;
  mdi: string;
  fixed: string;
}

export interface TariffValidation {
  /** The document to save; null while any field is invalid. */
  doc: TariffDoc | null;
  /** One message per window row (undefined = fine). */
  windowErrors: (string | undefined)[];
  /** Cross-window problem (overlap). */
  overlap?: string;
  rateErrors: Partial<Record<RateKey, string>>;
  /** Set only when every field check and the overlap check pass but the contract schema still rejects the document. */
  schemaError?: string;
  /** True when the saved document would let cost be computed. */
  configured: boolean;
  /** Plain-language peak / off-peak coverage of the 24 hours. */
  coverage: string;
  /** Hours 0..23: true = peak (valid windows only). */
  peakHours: boolean[];
}

export const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

const show = (n: number | null) => (n === null ? '' : String(n));

export function toForm(doc: TariffDoc): TariffForm {
  return {
    windows: doc.peakWindows.map((w) => ({ start: String(w.startHour), end: String(w.endHour) })),
    peak: show(doc.peakRatePerKwh),
    offPeak: show(doc.offPeakRatePerKwh),
    mdi: show(doc.mdiRatePerKw),
    fixed: show(doc.fixedChargePerMonth),
  };
}

/** Blank = null (not set); otherwise a number from 0 (a free rate is real) up to the contract maximum. */
export function parseRate(text: string): { value: number | null; error?: string } {
  const raw = text.trim();
  if (raw === '') return { value: null };
  // Digits, optional thousands grouping (1,250) and at most one decimal point. "3,2", "0x1F" and "1e3" are rejected.
  if (!/^(\d{1,3}(,\d{3})+|\d*)(\.\d+)?$/.test(raw) || raw === '.')
    return { value: null, error: 'Enter a number, 0 or more' };
  const n = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(n) || n < 0) return { value: null, error: 'Enter a number, 0 or more' };
  if (n > TARIFF_RATE_MAX)
    return { value: null, error: `Must be at most ${TARIFF_RATE_MAX.toLocaleString('en-PK')}` };
  return { value: n };
}

const isInt = (t: string, lo: number, hi: number) => {
  if (t.trim() === '') return false;
  const n = Number(t);
  return Number.isInteger(n) && n >= lo && n <= hi;
};

function describe(peakHours: boolean[], hasWindows: boolean): string {
  const peakCount = peakHours.filter(Boolean).length;
  if (!hasWindows || peakCount === 0)
    return 'No peak window: all 24 hours are charged at the off-peak rate.';
  const spans: string[] = [];
  for (let h = 0; h < 24; h++) {
    if (!peakHours[h]) continue;
    let e = h;
    while (e < 24 && peakHours[e]) e++;
    spans.push(`${hourLabel(h)} to ${hourLabel(e)}`);
    h = e;
  }
  const off = 24 - peakCount;
  return off === 0
    ? 'Every hour is peak: no hour is left for the off-peak rate.'
    : `Peak ${spans.join(', ')} (${peakCount} h). The other ${off} h are off-peak, so all 24 h are covered.`;
}

export function validateTariff(f: TariffForm): TariffValidation {
  const windowErrors: (string | undefined)[] = [];
  const valid: { startHour: number; endHour: number }[] = [];
  f.windows.forEach((w, i) => {
    if (!isInt(w.start, 0, 23) || !isInt(w.end, 1, 24)) {
      windowErrors[i] = 'Pick a start and an end hour';
    } else if (Number(w.end) <= Number(w.start)) {
      windowErrors[i] = 'End must be after start (a window across midnight is two windows)';
    } else {
      valid.push({ startHour: Number(w.start), endHour: Number(w.end) });
    }
  });

  let overlap: string | undefined;
  const sorted = [...valid].sort((a, b) => a.startHour - b.startHour);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.startHour < sorted[i - 1]!.endHour) {
      overlap = 'Peak windows must not overlap';
      break;
    }
  }

  const rateErrors: Partial<Record<RateKey, string>> = {};
  const rates = {} as Record<RateKey, number | null>;
  (['peak', 'offPeak', 'mdi', 'fixed'] as const).forEach((k) => {
    const r = parseRate(f[k]);
    rates[k] = r.value;
    if (r.error) rateErrors[k] = r.error;
  });

  const peakHours = Array.from({ length: 24 }, () => false);
  if (!overlap)
    valid.forEach((w) => {
      for (let h = w.startHour; h < w.endHour; h++) peakHours[h] = true;
    });

  const ok = windowErrors.every((e) => !e) && !overlap && Object.keys(rateErrors).length === 0;
  const candidate: TariffDoc | null = ok
    ? {
        schemaVersion: TARIFF_SCHEMA_VERSION,
        currency: TARIFF_CURRENCY,
        peakWindows: sorted,
        peakRatePerKwh: rates.peak,
        offPeakRatePerKwh: rates.offPeak,
        mdiRatePerKw: rates.mdi,
        fixedChargePerMonth: rates.fixed,
      }
    : null;
  // The contract schema has the last word before anything is saved.
  const parsed = candidate ? TariffDocSchema.safeParse(candidate) : null;
  const doc: TariffDoc | null = parsed?.success ? parsed.data : null;
  const schemaError =
    parsed && !parsed.success
      ? 'This tariff cannot be saved as it stands. Check the number of peak windows (at most 6) and the rates.'
      : undefined;
  return {
    doc,
    windowErrors,
    overlap,
    rateErrors,
    schemaError,
    configured: doc ? isTariffConfigured(doc) : false,
    coverage: describe(peakHours, valid.length > 0),
    peakHours,
  };
}

/** Why the saved tariff cannot price energy yet (empty when it can). */
export function missingText(doc: TariffDoc): string {
  if (isTariffConfigured(doc)) return '';
  if (doc.offPeakRatePerKwh === null) return 'Off-peak rate is not set';
  return 'Peak rate is not set';
}
