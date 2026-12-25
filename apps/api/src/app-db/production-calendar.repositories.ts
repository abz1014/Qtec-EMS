import { NotImplementedException } from '@nestjs/common';
import type { ShiftDef } from '@qtech-ems/contracts';

/** One stored production calendar rule (migration 0023, PostgreSQL only). */
export interface CalendarRuleRow {
  id: string;
  siteId: string;
  /** First production-day label the rule applies to (`YYYY-MM-DD`); null = from the beginning (one per site). */
  effectiveFrom: string | null;
  dayStart: string;
  shifts: ShiftDef[];
  createdAt: Date;
  createdBy: string | null;
  updatedAt: Date;
  updatedBy: string | null;
}

/** A rule as the person saw it when they started to change it. */
export interface CalendarRuleWas {
  effectiveFrom: string;
  dayStart: string;
  shifts: ShiftDef[];
}

/** Thrown by `update` and `remove` (inside the transaction) when the rule is not what `was` says. */
export class CalendarRuleChanged extends Error {
  constructor(
    message = 'Someone changed this rule after you opened this window. Nothing was saved. Close it and look again.',
  ) {
    super(message);
  }
}

/** Two rules of a site cannot start on the same date. */
export class CalendarStartTaken extends Error {
  constructor() {
    super('Another rule of this site already starts on that date.');
  }
}

export abstract class ProductionCalendarRepository {
  /** False on SQL Server: only the built-in default rule exists and the write endpoints answer 501. */
  abstract readonly supported: boolean;
  /** The site's rules, "from the beginning" first, then by start. Empty = the site has none stored. */
  abstract list(siteId: string): Promise<CalendarRuleRow[]>;
  /**
   * Adds a rule. When the site has no stored rule yet, `base` (the default rule) is stored first, in the same
   * transaction. Throws `CalendarStartTaken` on a duplicate start.
   */
  abstract insert(rule: CalendarRuleRow, base: CalendarRuleRow): Promise<void>;
  /**
   * Returns false when the id does not exist for the site. Throws `CalendarStartTaken` on a duplicate start and,
   * when `was` is given, `CalendarRuleChanged` when the stored rule is something else.
   */
  abstract update(
    siteId: string,
    id: string,
    effectiveFrom: string,
    dayStart: string,
    shifts: ShiftDef[],
    updatedAt: Date,
    updatedBy: string | null,
    was?: CalendarRuleWas,
  ): Promise<boolean>;
  /**
   * Returns false when the id does not exist for the site. When `was` is given and the stored rule is something
   * else, throws `CalendarRuleChanged`.
   */
  abstract remove(siteId: string, id: string, was?: CalendarRuleWas): Promise<boolean>;
}

/** SQL Server is frozen (OD-09): no stored calendar there, the built-in default is used. */
export class UnsupportedProductionCalendarRepository extends ProductionCalendarRepository {
  readonly supported = false;
  async list(): Promise<CalendarRuleRow[]> {
    return [];
  }
  private no(): never {
    throw new NotImplementedException('The production calendar cannot be changed on SQL Server');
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
