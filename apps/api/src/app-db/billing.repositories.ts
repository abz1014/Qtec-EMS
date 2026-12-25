import { ConflictException } from '@nestjs/common';
import type { DemandCombination, SanctionedLoad } from '@qtech-ems/contracts';

/** One stored utility connection with everything that hangs on it (migration 0031, PostgreSQL only). */
export interface ConnectionRow {
  id: string;
  siteId: string;
  name: string;
  billingDay: number | null;
  demandCombination: DemandCombination;
  revision: number;
  deviceIds: string[];
  billDates: string[];
  sanctionedLoads: SanctionedLoad[];
}

export type ConnectionValues = Pick<ConnectionRow, 'name' | 'billingDay' | 'demandCombination'>;

/** The writes and reads of one change; all of them run in one transaction, one change per site at a time. */
export interface BillingTx {
  list(): Promise<ConnectionRow[]>;
  /** Meters that belong to another site than this one. */
  otherSiteDevices(): Promise<Set<string>>;
  /** Which connection (of any site) each of these meters is assigned to. */
  assignments(deviceIds: readonly string[]): Promise<Map<string, string>>;
  insertConnection(id: string, values: ConnectionValues, by: string | null): Promise<void>;
  /** Sets name, billing day and demand choice, and raises the revision. */
  updateConnection(id: string, values: ConnectionValues, by: string | null): Promise<void>;
  /** Raises the revision (something else of the connection changed). */
  touch(id: string, by: string | null): Promise<void>;
  deleteConnection(id: string): Promise<void>;
  setIncomers(id: string, deviceIds: readonly string[]): Promise<void>;
  insertLoad(connectionId: string, load: SanctionedLoad, by: string | null): Promise<void>;
  updateLoad(load: SanctionedLoad, by: string | null): Promise<void>;
  deleteLoad(loadId: string): Promise<void>;
  insertDate(connectionId: string, date: string, by: string | null): Promise<void>;
  moveDate(connectionId: string, from: string, to: string, by: string | null): Promise<void>;
  deleteDate(connectionId: string, date: string): Promise<void>;
}

export abstract class BillingRepository {
  /** The site's connections, oldest first (by creation time). */
  abstract list(siteId: string): Promise<ConnectionRow[]>;
  /** Meters that belong to another site than this one. */
  abstract otherSiteDevices(siteId: string): Promise<Set<string>>;
  abstract change<T>(siteId: string, fn: (tx: BillingTx) => Promise<T>): Promise<T>;
}

/** SQL Server is frozen (OD-09): there are no utility connections there; every call answers 409. */
export class UnsupportedBillingRepository extends BillingRepository {
  private no(): never {
    throw new ConflictException(
      'Utility connections and bill dates are not available on SQL Server',
    );
  }
  async list(): Promise<ConnectionRow[]> {
    return this.no();
  }
  async otherSiteDevices(): Promise<Set<string>> {
    return this.no();
  }
  async change<T>(): Promise<T> {
    return this.no();
  }
}
