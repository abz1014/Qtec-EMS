import { BadRequestException } from '@nestjs/common';

export const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;

const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:\d{2})$/;
const MIN_YEAR = 1970;
const MAX_YEAR = 2200;

/**
 * Parse an ISO 8601 instant with an explicit offset (Z or +hh:mm). Returns null when malformed
 * or not a real calendar date (V8 would silently roll 2025-02-30 into March).
 */
export function parseIsoInstant(input: string): Date | null {
  // A literal "+" in a query string is decoded as a space; accept "…T10:00:00 05:00" as "+05:00".
  const text = input.trim().replace(/ (\d{2}:\d{2})$/, '+$1');
  const m = ISO_RE.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number);
  if (y < MIN_YEAR || y > MAX_YEAR) return null;
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return null;
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  const offset = m[8];
  if (offset !== 'Z') {
    const [oh, om] = offset.slice(1).split(':').map(Number);
    if (oh > 23 || om > 59) return null;
  }
  const t = Date.parse(
    `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}${m[7] ? '.' + m[7].slice(0, 3).padEnd(3, '0') : ''}${offset}`,
  );
  return Number.isNaN(t) ? null : new Date(t);
}

/** Collects validation problems for a query string object so a 400 can list all of them. */
export class QueryReader {
  private readonly errors: string[] = [];

  constructor(private readonly query: Record<string, unknown>) {}

  fail(message: string): void {
    this.errors.push(message);
  }

  get ok(): boolean {
    return this.errors.length === 0;
  }

  /** Throw a 400 listing every problem found so far. */
  done(): void {
    if (this.errors.length > 0) throw new BadRequestException(this.errors.join('; '));
  }

  /** Raw single value, or undefined when absent/empty. A repeated parameter is an error. */
  private single(name: string): string | undefined {
    const v = this.query[name];
    if (v === undefined || v === null || v === '') return undefined;
    if (Array.isArray(v)) {
      this.fail(`${name} must be given once`);
      return undefined;
    }
    if (typeof v !== 'string') {
      this.fail(`${name} must be a string`);
      return undefined;
    }
    return v;
  }

  instant(name: string, required: boolean): Date | undefined {
    const v = this.single(name);
    if (v === undefined) {
      if (required)
        this.fail(`${name} is required (ISO 8601 with offset, e.g. 2025-03-10T00:00:00Z)`);
      return undefined;
    }
    const d = parseIsoInstant(v);
    if (!d) {
      this.fail(`${name} must be an ISO 8601 timestamp with offset, e.g. 2025-03-10T00:00:00Z`);
      return undefined;
    }
    return d;
  }

  int(name: string, opts: { min: number; max: number; default?: number }): number | undefined {
    const v = this.single(name);
    if (v === undefined) return opts.default;
    if (!/^\d{1,9}$/.test(v) || Number(v) < opts.min || Number(v) > opts.max) {
      this.fail(`${name} must be an integer between ${opts.min} and ${opts.max}`);
      return undefined;
    }
    return Number(v);
  }

  oneOf<T extends string>(name: string, values: readonly T[], required: boolean): T | undefined {
    const v = this.single(name);
    if (v === undefined) {
      if (required) this.fail(`${name} is required (one of ${values.join(', ')})`);
      return undefined;
    }
    if (!(values as readonly string[]).includes(v)) {
      this.fail(`${name} must be one of ${values.join(', ')}`);
      return undefined;
    }
    return v as T;
  }

  /** A single identifier matching ID_RE. */
  id(name: string, required: boolean): string | undefined {
    const v = this.single(name);
    if (v === undefined) {
      if (required) this.fail(`${name} is required`);
      return undefined;
    }
    if (!ID_RE.test(v)) {
      this.fail(`${name} must match ${ID_RE.source}`);
      return undefined;
    }
    return v;
  }

  /** Repeatable and/or comma separated identifiers, de-duplicated, order preserved. */
  idList(name: string, max: number, required: boolean): string[] {
    const raw = this.query[name];
    const parts: string[] = [];
    for (const item of Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]) {
      if (typeof item !== 'string') {
        this.fail(`${name} must be a string`);
        return [];
      }
      for (const p of item.split(',')) if (p.trim() !== '') parts.push(p.trim());
    }
    const unique = [...new Set(parts)];
    if (unique.length === 0) {
      if (required) this.fail(`${name} is required (repeat the parameter or use a comma list)`);
      return [];
    }
    const bad = unique.filter((p) => !ID_RE.test(p));
    if (bad.length > 0) {
      this.fail(`${name} entries must match ${ID_RE.source}`);
      return [];
    }
    if (unique.length > max) {
      this.fail(`${name} accepts at most ${max} values`);
      return [];
    }
    return unique;
  }

  /** from < to and span <= maxSpanMs, when both are present. */
  range(from: Date | undefined, to: Date | undefined, maxSpanMs: number, maxLabel: string): void {
    if (!from || !to) return;
    if (from.getTime() >= to.getTime()) this.fail('from must be earlier than to');
    else if (to.getTime() - from.getTime() > maxSpanMs)
      this.fail(`time span must not exceed ${maxLabel}`);
  }
}

export const FIVE_YEARS_MS = 5 * 366 * 86_400_000;
