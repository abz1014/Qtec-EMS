/** Per-meter reference values from the template tag metadata (same keys the device page uses). */
export interface DeviceRefs {
  nominalV: number | null;
  tolPct: number | null;
  nominalHz: number | null;
  tolHz: number | null;
  pfMin: number | null;
  /** Multiply `p_*` readings by this to get kW. */
  kwFactor: number;
}

export const NO_REFS: DeviceRefs = {
  nominalV: null,
  tolPct: null,
  nominalHz: null,
  tolHz: null,
  pfMin: null,
  kwFactor: 1,
};

export function refsFromTags(
  tags: { key: string; unit: string | null; meta: Record<string, unknown> }[],
): DeviceRefs {
  const metaNum = (keys: string[], field: string): number | null => {
    for (const k of keys) {
      const v = tags.find((t) => t.key === k)?.meta?.[field];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
    }
    return null;
  };
  const unit = tags.find((t) => t.key === 'p_total')?.unit?.toLowerCase();
  return {
    nominalV: metaNum(['v_an', 'v_bn', 'v_cn', 'v_ln_avg'], 'nominal'),
    tolPct: metaNum(['v_an', 'v_ln_avg'], 'tolerance_pct'),
    nominalHz: metaNum(['freq'], 'nominal'),
    tolHz: metaNum(['freq'], 'tolerance'),
    pfMin: metaNum(['pf_total'], 'min'),
    kwFactor: unit === 'w' ? 0.001 : unit === 'mw' ? 1000 : 1,
  };
}

/** Meters whose references are equal evaluate with the same engine rule. */
export const refsSignature = (r: DeviceRefs): string =>
  [r.nominalV, r.tolPct, r.nominalHz, r.tolHz, r.pfMin].join('|');
