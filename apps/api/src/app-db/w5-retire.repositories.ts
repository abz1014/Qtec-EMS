import type { AlarmRuleRecord } from './alarm.repositories';

/**
 * Repository of the W5 demand rule retirement (Wave 4, B2.6w, migration 0013). The abstract class is the contract
 * both dialects implement (`pg-w5-retire.repositories.ts`, `mssql-w5-retire.repositories.ts`); the pure
 * converter and the runner are in `alarms/w5-demand-retire.ts` and only talk to this class.
 *
 * Rules every implementation follows:
 * - SQL never reads inside JSON. The rule documents are built and validated in TypeScript; the backup columns are
 *   raw copies.
 * - `convertSite` is ONE transaction per site: it re-reads the live rows under a lock, copies the W5 row into the
 *   backup table again (so an edit made after `up` is kept), asks the planner for the result, writes the rule rows,
 *   the backup row and the audit row. A planner failure or any error rolls the whole site back.
 * - timestamps come from the caller (`at`), never `now()`.
 */

/** What the planner sees for one W5 demand row, read inside the site transaction. */
export interface W5RetireInput {
  siteId: string;
  /** The live doc-less W5 demand rule (its `doc` is the synthesised legacy document). */
  w5: AlarmRuleRecord;
  /** The live document demand_mdi rules of the site, oldest first (ties by id). */
  docRules: AlarmRuleRecord[];
}

/** What the planner decided for one W5 row. */
export type W5Plan =
  | { ok: false; error: string }
  | {
      ok: true;
      action: 'converted';
      /** The full document stored on the W5 row (validated with AlarmRuleDocSchema). */
      doc: Record<string, unknown>;
      /** The `name` column (equals `doc.name`). */
      name: string;
      /** The `enabled` column (equals `doc.enabled`). */
      enabled: boolean;
      /** Audit detail (the case and the values before and after). */
      detail: Record<string, unknown>;
    }
  | {
      ok: true;
      action: 'merged';
      targetId: string;
      /** The target's new document, or null when the target is left exactly as it is. */
      doc: Record<string, unknown> | null;
      enabled: boolean;
      detail: Record<string, unknown>;
    };

export interface W5SiteRuleResult {
  w5RuleId: string;
  action: 'converted' | 'merged';
  /** The document rule that now carries the demand rule (the W5 id when converted). */
  ruleId: string;
}

export interface W5SiteResult {
  siteId: string;
  ok: boolean;
  /** Set when `ok` is false: the site was left exactly as it was. */
  error?: string;
  rules: W5SiteRuleResult[];
}

export interface W5ConvertContext {
  at: Date;
  /** Audit actor name, for example `cli:alice`. */
  actorName: string;
}

/** A row of `app.alarm_rule_w5_backup` as the repositories expose it (the W5 rule columns are `rule`). */
export interface W5BackupRecord {
  rule: AlarmRuleRecord;
  action: 'converted' | 'merged' | null;
  mergedInto: string | null;
  targetDocBefore: Record<string, unknown> | null;
  targetEnabledBefore: boolean | null;
  targetRevisionBefore: number | null;
  targetUpdatedAtBefore: Date | null;
  convertedAt: Date | null;
}

/** Thrown when migration 0013 is not applied (the backup table is missing). */
export class W5BackupMissingError extends Error {
  constructor() {
    super('app.alarm_rule_w5_backup does not exist: apply migration 0013 first');
  }
}

/** Thrown inside a site transaction to roll it back when the planner refuses. */
export class W5PlanFailure extends Error {}

export abstract class W5DemandRetireRepository {
  /** Sites that still have a live doc-less W5 demand rule. Throws W5BackupMissingError before 0013. */
  abstract listPendingSites(): Promise<string[]>;

  /** Converts or merges every live W5 demand rule of one site in one transaction (see above). */
  abstract convertSite(
    siteId: string,
    planner: (input: W5RetireInput) => W5Plan,
    ctx: W5ConvertContext,
  ): Promise<W5SiteResult>;

  /**
   * `--revert`, in one transaction: for every backup row with action `converted` whose rule still exists, lets
   * `update` return the `params` to store in the backup (the caller copies the current `doc.warnPct` into
   * `params.pct`). Returns how many backup rows changed.
   */
  abstract revertSetpoints(
    update: (
      rule: AlarmRuleRecord,
      backupParams: Record<string, number | null>,
    ) => Record<string, number | null>,
  ): Promise<number>;

  /** Every backup row, oldest first (tests and the CLI status line). */
  abstract listBackup(): Promise<W5BackupRecord[]>;
}
