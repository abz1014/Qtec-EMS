import { NotImplementedException } from '@nestjs/common';

/** One stored tariff version (migration 0019, PostgreSQL only). */
export interface TariffVersionRecord {
  id: string;
  /** The instant it takes effect; null = from the beginning (exactly one row). */
  effectiveFrom: Date | null;
  /** A TariffDoc as stored; validated by the service on read. */
  rates: unknown;
  createdAt: Date;
  createdBy: string | null;
  updatedAt: Date;
  updatedBy: string | null;
}

/** Two versions cannot start at the same instant (or both be "from the beginning"). */
export class TariffVersionStartTaken extends Error {
  constructor() {
    super('Another tariff version already starts at that time.');
  }
}

/** A later version cannot be added before version 1 exists. */
export class TariffVersionNoFirst extends Error {
  constructor() {
    super('There is no first tariff version yet.');
  }
}

/** The versions changed between reading them and writing (another administrator saved). */
export class TariffVersionsChanged extends Error {
  constructor() {
    super(
      'Someone else changed the tariff while you were working on it. Nothing was saved. Check your change again.',
    );
  }
}

/** Identifies the stored versions a change was worked out from. */
export function versionsFingerprint(rows: readonly TariffVersionRecord[]): string {
  return JSON.stringify(
    rows.map((r) => [
      r.id,
      r.effectiveFrom?.getTime() ?? null,
      r.updatedAt.getTime(),
      JSON.stringify(r.rates),
    ]),
  );
}

export abstract class TariffVersionRepository {
  /** False on SQL Server: the version endpoints answer 501 and the single stored tariff is used. */
  abstract readonly supported: boolean;
  /** All versions, "from the beginning" first, then by start. */
  abstract list(): Promise<TariffVersionRecord[]>;
  /**
   * Every write takes `expected`, the `versionsFingerprint` the change was worked out from. It is compared under the
   * version lock; when the stored versions differ, `TariffVersionsChanged` is thrown and nothing is written.
   * `insert` and `update` throw `TariffVersionStartTaken` on a duplicate start.
   */
  abstract insert(r: TariffVersionRecord, expected: string): Promise<void>;
  /** Returns false when the id does not exist. Throws `TariffVersionStartTaken` on a duplicate start. */
  abstract update(
    id: string,
    effectiveFrom: Date | null,
    rates: unknown,
    updatedAt: Date,
    updatedBy: string | null,
    expected: string,
  ): Promise<boolean>;
  /** Returns false when the id does not exist. */
  abstract remove(id: string, expected: string): Promise<boolean>;
}

/** SQL Server is frozen (OD-09): no tariff versions there. */
export class UnsupportedTariffVersionRepository extends TariffVersionRepository {
  readonly supported = false;
  private no(): never {
    throw new NotImplementedException('Tariff versions are not available on SQL Server');
  }
  async list(): Promise<TariffVersionRecord[]> {
    return this.no();
  }
  async insert(): Promise<void> {
    return this.no();
  }
  async update(): Promise<boolean> {
    return this.no();
  }
  async remove(): Promise<boolean> {
    return this.no();
  }
}
