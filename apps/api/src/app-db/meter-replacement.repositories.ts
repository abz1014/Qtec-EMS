import type { PlaceLink } from '@qtech-ems/contracts';

/** One stored replacement of a meter at a tree node (migration 0036, PostgreSQL only). */
export interface MeterReplacementRow extends PlaceLink {
  id: string;
  siteId: string;
  nodeId: string;
  oldEndAt: Date;
  newStartAt: Date;
  oldFinalKwh: number | null;
  newFirstKwh: number | null;
  oldCtRatio: string | null;
  oldPtRatio: string | null;
  newCtRatio: string | null;
  newPtRatio: string | null;
  newSerial: string | null;
  note: string | null;
  /** The `...Before` values are what an undo puts back. */
  oldRetiredAtBefore: Date | null;
  oldRetiredByBefore: string | null;
  oldRetiredSetAtBefore: Date | null;
  newNodeBefore: unknown;
  billConnectionBefore: string | null;
  placeDeviceBefore: string | null;
  newBillConnectionBefore: string | null;
  createdBy: string | null;
  createdAt: Date;
  undoneBy: string | null;
  undoneAt: Date | null;
}

export abstract class MeterReplacementRepository {
  /**
   * Every link of the site (of every site when none is given), undone ones too, oldest end first. `not_available` when this database cannot hold
   * links (SQL Server, or a database without migration 0036); it is not the same as "no links".
   */
  abstract list(siteId?: string): Promise<MeterReplacementRow[] | 'not_available'>;
}

/** SQL Server is frozen (OD-09): it keeps no links. */
export class UnsupportedMeterReplacementRepository extends MeterReplacementRepository {
  async list(): Promise<'not_available'> {
    return 'not_available';
  }
}
