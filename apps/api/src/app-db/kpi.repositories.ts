/** KPI denominators (B5.2, migration 0015). Raw storage only; the API converts site ISO times to instants. */
import type { KpiDenominatorWas, KpiPeriodGrain } from '@qtech-ems/contracts';

export interface KpiDenominatorRecord {
  siteId: string;
  id: string;
  /** The UTC instant of the period start. */
  periodStart: Date;
  name: string;
  unit: string;
  periodGrain: KpiPeriodGrain;
  /** Greater than 0 (CHECK on both engines). */
  value: number;
  /** A display-name label; no FK, so it survives the user. */
  enteredBy: string | null;
  enteredAt: Date | null;
}

export interface KpiRemoval {
  siteId: string;
  id: string;
  periodStart: Date;
  /** What the entry must still be (see `KpiDenominatorWas`); absent: not checked. */
  was?: KpiDenominatorWas;
}

export interface KpiUpsert extends KpiDenominatorRecord {
  /** What the entry must still be, null: it must still not be there; absent: not checked. */
  was?: KpiDenominatorWas | null;
}

/** Thrown by `apply` (inside its transaction) when an entry is not what `was` says; nothing is stored. */
export class KpiChangedSince extends Error {}

export const sameAsWas = (
  now: KpiDenominatorWas | undefined,
  was: KpiDenominatorWas | null,
): boolean =>
  was === null
    ? now === undefined
    : now !== undefined &&
      now.name === was.name &&
      now.unit === was.unit &&
      Number(now.value) === was.value;

/**
 * A KPI id has one period type. Thrown by `apply` (inside its transaction) when an upsert has another grain than the
 * rows already stored for the id; the whole save is rolled back.
 */
export class KpiGrainConflict extends Error {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly storedGrain: KpiPeriodGrain,
    readonly wantedGrain: KpiPeriodGrain,
  ) {
    super(`${name} is entered per ${storedGrain}; it cannot also have a ${wantedGrain} entry.`);
  }
}

export abstract class KpiRepository {
  /** A site's denominators with `from <= period_start < to` (either bound optional), ordered by id then period. */
  abstract list(siteId: string, from?: Date, to?: Date): Promise<KpiDenominatorRecord[]>;
  /** Removes, then upserts by (siteId, id, periodStart), in one transaction. Throws `KpiGrainConflict` (nothing stored) when an id would get two period types, `KpiChangedSince` when a `was` no longer holds. */
  abstract apply(upserts: KpiUpsert[], removes: KpiRemoval[]): Promise<void>;
}
