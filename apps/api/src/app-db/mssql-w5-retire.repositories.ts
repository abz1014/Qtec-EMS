import { MssqlAppDb, MssqlTx, json, nv } from './mssql-app-db';
import { AlarmRuleRecord, RULE_SELECT_COLS, RuleRow, toRuleRecord } from './alarm.repositories';
import {
  W5BackupMissingError,
  W5BackupRecord,
  W5ConvertContext,
  W5DemandRetireRepository,
  W5Plan,
  W5PlanFailure,
  W5RetireInput,
  W5SiteResult,
} from './w5-retire.repositories';

/** The alarm_rule columns the backup copies (same names in both tables). */
const COPY_COLS = `name, kind, category, enabled, priority, scope_node_id, params, raise_delay_s, clear_delay_s, doc,
  is_system_override, revision, created_by, created_at, updated_at, deleted_at`;
const COPY_SET = COPY_COLS.split(',')
  .map((c) => c.trim())
  .map((c) => `b.${c} = r.${c}`)
  .join(', ');

const LIVE_W5 = `kind = 'demand_mdi' AND doc IS NULL AND deleted_at IS NULL AND is_system_override = 0`;

/** 208 = invalid object name. */
const isMissingTable = (err: unknown): boolean => (err as { number?: number }).number === 208;

interface BackupRow extends RuleRow {
  action: 'converted' | 'merged' | null;
  merged_into: string | null;
  target_doc_before: unknown;
  target_enabled_before: boolean | number | null;
  target_revision_before: number | null;
  target_updated_at_before: Date | null;
  converted_at: Date | null;
}

const parseDoc = (v: unknown): Record<string, unknown> | null =>
  v === null || v === undefined
    ? null
    : ((typeof v === 'string' ? JSON.parse(v) : v) as Record<string, unknown>);

export class MssqlW5DemandRetireRepository extends W5DemandRetireRepository {
  constructor(private readonly db: MssqlAppDb) {
    super();
  }

  private async requireBackup(): Promise<void> {
    try {
      await this.db.query(`SELECT 1 AS x FROM app.alarm_rule_w5_backup WHERE 1 = 0`);
    } catch (err) {
      if (isMissingTable(err)) throw new W5BackupMissingError();
      throw err;
    }
  }

  async listPendingSites(): Promise<string[]> {
    await this.requireBackup();
    const rows = await this.db.query<{ site_id: string }>(
      `SELECT DISTINCT site_id FROM app.alarm_rule WHERE ${LIVE_W5} ORDER BY site_id`,
    );
    return rows.map((r) => r.site_id);
  }

  async convertSite(
    siteId: string,
    planner: (input: W5RetireInput) => W5Plan,
    ctx: W5ConvertContext,
  ): Promise<W5SiteResult> {
    await this.requireBackup();
    try {
      return await this.db.transaction(async (tx) => {
        const w5Rows = await tx.query<RuleRow>(
          `SELECT ${RULE_SELECT_COLS} FROM app.alarm_rule WITH (UPDLOCK, HOLDLOCK)
            WHERE site_id = @p1 AND ${LIVE_W5} ORDER BY created_at, id`,
          [siteId],
        );
        const rules: W5SiteResult['rules'] = [];
        for (const row of w5Rows) {
          // re-read the targets for every row: an earlier row of this site may have changed one
          const docRows = await tx.query<RuleRow>(
            `SELECT ${RULE_SELECT_COLS} FROM app.alarm_rule WITH (UPDLOCK, HOLDLOCK)
              WHERE site_id = @p1 AND kind = 'demand_mdi' AND doc IS NOT NULL AND deleted_at IS NULL
                AND is_system_override = 0
              ORDER BY created_at, id`,
            [siteId],
          );
          const w5 = toRuleRecord(row);
          await this.recopy(tx, w5.id);
          const plan = planner({ siteId, w5, docRules: docRows.map(toRuleRecord) });
          if (!plan.ok) throw new W5PlanFailure(plan.error);
          const ruleId = plan.action === 'converted' ? w5.id : plan.targetId;
          await this.apply(tx, w5, plan, ctx);
          await tx.execute(
            `INSERT INTO app.audit_event (actor_id, actor_name, action, target_type, target_id, detail, ip)
             VALUES (NULL, @p1, 'alarm_rule_migrate', 'alarm_rule', @p2, @p3, NULL)`,
            [nv(ctx.actorName), ruleId, json({ siteId, w5RuleId: w5.id, ruleId, ...plan.detail })],
          );
          rules.push({ w5RuleId: w5.id, action: plan.action, ruleId });
        }
        return { siteId, ok: true, rules };
      });
    } catch (err) {
      if (err instanceof W5PlanFailure) return { siteId, ok: false, error: err.message, rules: [] };
      throw err;
    }
  }

  /** Copies the live W5 row into the backup again (an edit since `up` is kept). Inserts it when missing. */
  private async recopy(tx: MssqlTx, id: string): Promise<void> {
    await tx.execute(
      `UPDATE b SET b.site_id = r.site_id, ${COPY_SET}
         FROM app.alarm_rule_w5_backup AS b JOIN app.alarm_rule AS r ON r.id = b.id
        WHERE r.id = @p1 AND b.action IS NULL`,
      [id],
    );
    await tx.execute(
      `INSERT INTO app.alarm_rule_w5_backup (id, site_id, ${COPY_COLS})
       SELECT id, site_id, ${COPY_COLS} FROM app.alarm_rule AS r
        WHERE r.id = @p1 AND NOT EXISTS (SELECT 1 FROM app.alarm_rule_w5_backup AS b WHERE b.id = r.id)`,
      [id],
    );
  }

  private async apply(
    tx: MssqlTx,
    w5: AlarmRuleRecord,
    plan: Extract<W5Plan, { ok: true }>,
    ctx: W5ConvertContext,
  ): Promise<void> {
    if (plan.action === 'converted') {
      const n = await tx.execute(
        `UPDATE app.alarm_rule SET name = @p2, doc = @p3, enabled = @p4, revision = revision + 1, updated_at = @p5
          WHERE id = @p1 AND doc IS NULL AND deleted_at IS NULL`,
        [w5.id, nv(plan.name), json(plan.doc), plan.enabled, ctx.at],
      );
      if (n !== 1) throw new Error(`W5 demand rule ${w5.id} changed during the conversion`);
      await tx.execute(
        `UPDATE app.alarm_rule_w5_backup SET action = 'converted', converted_at = @p2 WHERE id = @p1`,
        [w5.id, ctx.at],
      );
      return;
    }
    // merged: keep the target's values first (raw copies), then write the target and soft delete the W5 row
    await tx.execute(
      `UPDATE b
          SET b.action = 'merged', b.merged_into = @p2, b.converted_at = @p3, b.target_doc_before = t.doc,
              b.target_enabled_before = t.enabled, b.target_revision_before = t.revision,
              b.target_updated_at_before = t.updated_at
         FROM app.alarm_rule_w5_backup AS b, app.alarm_rule AS t WHERE b.id = @p1 AND t.id = @p2`,
      [w5.id, plan.targetId, ctx.at],
    );
    if (plan.doc !== null) {
      const n = await tx.execute(
        `UPDATE app.alarm_rule SET doc = @p2, enabled = @p3, revision = revision + 1, updated_at = @p4
          WHERE id = @p1 AND deleted_at IS NULL`,
        [plan.targetId, json(plan.doc), plan.enabled, ctx.at],
      );
      if (n !== 1) throw new Error(`demand rule ${plan.targetId} changed during the merge`);
    }
    const d = await tx.execute(
      `UPDATE app.alarm_rule SET deleted_at = @p2, updated_at = @p2, revision = revision + 1
        WHERE id = @p1 AND doc IS NULL AND deleted_at IS NULL`,
      [w5.id, ctx.at],
    );
    if (d !== 1) throw new Error(`W5 demand rule ${w5.id} changed during the merge`);
  }

  async revertSetpoints(
    update: (
      rule: AlarmRuleRecord,
      backupParams: Record<string, number | null>,
    ) => Record<string, number | null>,
  ): Promise<number> {
    await this.requireBackup();
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ id: string; params: unknown }>(
        `SELECT id, params FROM app.alarm_rule_w5_backup WITH (UPDLOCK, HOLDLOCK)
          WHERE action = 'converted' ORDER BY id`,
      );
      let changed = 0;
      for (const b of rows) {
        const cur = (
          await tx.query<RuleRow>(
            `SELECT ${RULE_SELECT_COLS} FROM app.alarm_rule WHERE id = @p1 AND deleted_at IS NULL`,
            [b.id],
          )
        )[0];
        if (!cur) continue;
        const before = (parseDoc(b.params) ?? {}) as Record<string, number | null>;
        const after = update(toRuleRecord(cur), before);
        if (JSON.stringify(after) === JSON.stringify(before)) continue;
        changed += await tx.execute(
          `UPDATE app.alarm_rule_w5_backup SET params = @p2 WHERE id = @p1`,
          [b.id, json(after)],
        );
      }
      return changed;
    });
  }

  async listBackup(): Promise<W5BackupRecord[]> {
    await this.requireBackup();
    const rows = await this.db.query<BackupRow>(
      `SELECT ${RULE_SELECT_COLS}, action, merged_into, target_doc_before, target_enabled_before,
              target_revision_before, target_updated_at_before, converted_at
         FROM app.alarm_rule_w5_backup ORDER BY created_at, id`,
    );
    return rows.map((r) => ({
      rule: toRuleRecord(r),
      action: r.action,
      mergedInto: r.merged_into,
      targetDocBefore: parseDoc(r.target_doc_before),
      targetEnabledBefore:
        r.target_enabled_before === null ? null : Boolean(r.target_enabled_before),
      targetRevisionBefore: r.target_revision_before,
      targetUpdatedAtBefore: r.target_updated_at_before,
      convertedAt: r.converted_at,
    }));
  }
}
