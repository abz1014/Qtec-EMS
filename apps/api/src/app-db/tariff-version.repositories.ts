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

export abstract class TariffVersionRepository {
  /** False on SQL Server: the version endpoints answer 501 and the single stored tariff is used. */
  abstract readonly supported: boolean;
  /** All versions, "from the beginning" first, then by start. */
  abstract list(): Promise<TariffVersionRecord[]>;
  /** Throws `TariffVersionStartTaken` on a duplicate start. */
  abstract insert(r: TariffVersionRecord): Promise<void>;
  /** Returns false when the id does not exist. Throws `TariffVersionStartTaken` on a duplicate start. */
  abstract update(
    id: string,
    effectiveFrom: Date | null,
    rates: unknown,
    updatedAt: Date,
    updatedBy: string | null,
  ): Promise<boolean>;
  /** Returns false when the id does not exist. */
  abstract remove(id: string): Promise<boolean>;
  /**
   * The old single-tariff save, in ONE transaction under the same lock as every version write: with more than one
   * version nothing is written (`conflict`); otherwise the rates go to version 1 (created when none exists) and to
   * the `tariff_doc` setting. `before` is the rates version 1 had (or the setting when there was no version).
   */
  abstract legacySave(
    rates: unknown,
    at: Date,
    byName: string | null,
    byId: string | null,
    newId: string,
  ): Promise<{ conflict: boolean; before: unknown }>;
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
  async legacySave(): Promise<{ conflict: boolean; before: unknown }> {
    return this.no();
  }
}
