// Deviation register (docs/redesign/deviations.md) parsing and the allowlist rules for route configs. Pure: no browser.
//
// A route config may waive a failure only through an `allow` entry that names a register row. The row must exist and its Decision
// must start with Match, Approved or Record only. Proposed, Pending, Rejected and Closed rows never waive anything.

/** Decisions that make a row usable as an allowlist key. */
export const WAIVING_DECISIONS = [/^approved\b/i, /^match\b/i, /^record only\b/i];

/** Normalise 16, "16", "dev-16", "DEV-016" to "DEV-016". Returns null when it is not an id. */
export function normalizeRowId(v) {
  const m = /^(?:dev-)?(\d{1,4})$/i.exec(String(v).trim());
  return m ? `DEV-${m[1].padStart(3, '0')}` : null;
}

/** @returns {Map<string,{id:string, decision:string, waives:boolean, screen:string}>} */
export function parseDeviations(markdown) {
  const rows = new Map();
  for (const line of markdown.split(/\r?\n/)) {
    if (!/^\|\s*DEV-\d+\s*\|/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const id = cells[0];
    const decision = cells[cells.length - 1] ?? '';
    // DEV-000 is the template row, never a real deviation.
    rows.set(id, { id, screen: cells[1] ?? '', decision, waives: id !== 'DEV-000' && WAIVING_DECISIONS.some((re) => re.test(decision)) });
  }
  return rows;
}

/**
 * Check every allow entry of one config. Returns the problems (empty = valid); callers fail the run on any.
 * @param {{row:string|number, box?:string, maxMaskedPct?:number, maxUnmaskedPct?:number, size?:string, note?:string}[]} allow
 * @param {string[]} [sizes] the config's own window sizes ("WIDTHxHEIGHT"), which an entry's "size" must be one of
 */
export const ALLOW_KEYS = new Set(['row', 'box', 'maxMaskedPct', 'maxUnmaskedPct', 'maskCap', 'size', 'note']);
/** Hard ceiling for a pixel-limit allowance, in percent: a row can justify a bit more, never a different page. */
export const ALLOW_PIXEL_CEILING_PCT = 20;

export function validateAllow(allow, deviations, where = 'config', sizes) {
  const problems = [];
  if (allow !== undefined && !Array.isArray(allow)) return [`${where}: "allow" must be an array`];
  for (const [i, entry] of (allow ?? []).entries()) {
    const at = `${where} allow[${i}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${at}: must be an object`);
      continue;
    }
    for (const k of Object.keys(entry)) if (!ALLOW_KEYS.has(k)) problems.push(`${at}: unknown key "${k}" (known: ${[...ALLOW_KEYS].join(', ')})`);
    const id = normalizeRowId(entry?.row);
    if (!id) {
      problems.push(`${at}: "row" must be a deviation id such as "DEV-016" (got ${JSON.stringify(entry?.row)})`);
      continue;
    }
    const row = deviations.get(id);
    if (!row) problems.push(`${at}: ${id} does not exist in docs/redesign/deviations.md`);
    else if (!row.waives) problems.push(`${at}: ${id} has Decision "${row.decision}"; only Approved, Match or Record only rows can waive a failure`);
    if (!entry.note || typeof entry.note !== 'string') problems.push(`${at}: "note" (why this difference is accepted) is required`);
    if (entry.box === undefined && entry.maxMaskedPct === undefined && entry.maxUnmaskedPct === undefined && entry.maskCap === undefined) {
      problems.push(`${at}: give "box", "maxMaskedPct", "maxUnmaskedPct" or "maskCap": true (an entry that waives nothing is not allowed)`);
    }
    if (entry.box !== undefined && (typeof entry.box !== 'string' || !entry.box)) problems.push(`${at}: "box" must be a non-empty string such as "tabs#2"`);
    if (entry.maskCap !== undefined && entry.maskCap !== true) problems.push(`${at}: "maskCap" must be true (it marks the config's own maskCap as justified by this row)`);
    if (entry.size !== undefined) {
      if (typeof entry.size !== 'string' || !/^\d+x\d+$/.test(entry.size)) problems.push(`${at}: "size" must be "WIDTHxHEIGHT"`);
      else if (sizes && !sizes.includes(entry.size)) problems.push(`${at}: "size" ${entry.size} is not a size of this config (${sizes.join(', ')})`);
      if (entry.box !== undefined || entry.maskCap !== undefined) problems.push(`${at}: "size" goes with "maxMaskedPct" / "maxUnmaskedPct" only`);
    }
    for (const k of ['maxMaskedPct', 'maxUnmaskedPct']) {
      if (entry[k] !== undefined && !(typeof entry[k] === 'number' && entry[k] > 0 && entry[k] <= ALLOW_PIXEL_CEILING_PCT)) {
        problems.push(`${at}: ${k} must be a number in (0, ${ALLOW_PIXEL_CEILING_PCT}] (hard ceiling)`);
      }
    }
  }
  return problems;
}

/** Does allow entry `box` ("name" or "name#index") cover this compared box row? */
function boxMatches(spec, b) {
  const [name, idx] = String(spec).split('#');
  return b.name === name && (idx === undefined || Number(idx) === b.index);
}

/**
 * Mark failing boxes covered by an allow entry as waived (`waived` = row id). Returns new box rows plus the allow entries that
 * waived nothing (stale entries: reported, not failed).
 */
export function applyAllow(boxes, allow = []) {
  const used = new Set();
  const out = boxes.map((b) => {
    if (b.ok) return b;
    const hit = allow.findIndex((e) => e.box !== undefined && boxMatches(e.box, b));
    if (hit < 0) return b;
    used.add(hit);
    return { ...b, waived: normalizeRowId(allow[hit].row) };
  });
  const unused = allow.filter((e, i) => e.box !== undefined && !used.has(i));
  return { boxes: out, unused };
}

/** Thresholds after applying the pixel allowances (a waiver can only raise a limit). An entry with "size" counts at that size only. */
export function allowedThresholds(base, allow = [], size) {
  const t = { ...base };
  for (const e of allow) {
    if (e.size !== undefined && e.size !== size) continue;
    if (typeof e.maxMaskedPct === 'number') t.maskedMaxPct = Math.max(t.maskedMaxPct, e.maxMaskedPct);
    if (typeof e.maxUnmaskedPct === 'number') t.unmaskedMaxPct = Math.max(t.unmaskedMaxPct, e.maxUnmaskedPct);
  }
  return t;
}
