import { randomUUID } from 'node:crypto';
import { AlarmCountsDto } from '@qtech-ems/contracts';
import sql from 'mssql';
import { MssqlAppDb, MssqlParam, MssqlTx, TypedParam, big, json, nv } from './mssql-app-db';
import {
  AckActor,
  AlarmAckOutcome,
  AlarmExtremePhaseDb,
  AlarmInstanceRecord,
  AlarmInstanceRepository,
  AlarmListFilter,
  AlarmListPage,
  AlarmPickupInput,
  AlarmPickupResult,
  AlarmRow,
  AlarmRuleRecord,
  AlarmRuleRepository,
  AlarmRulePatchInput,
  AlarmTransitionPageRecord,
  AlarmTransitionRecord,
  IncidentDetailRecord,
  IncidentListFilter,
  IncidentPage,
  IncidentRecord,
  IncidentRepository,
  INCIDENT_SELECT_COLS,
  IncidentRow,
  NewAlarmRuleInput,
  NewTransitionInput,
  PICKUP_TS,
  alarmSelectCols,
  PRIORITY_RANK_CASE,
  RULE_SELECT_COLS,
  RuleRow,
  RuleWriteResult,
  SqlDialect,
  SystemOverrideInput,
  TRANSITION_SELECT_COLS,
  TransitionQuery,
  TransitionRow,
  alarmOrderBy,
  buildAlarmWhere,
  clampLimit,
  countsSql,
  priorityFromRank,
  toAlarmInstance,
  toCounts,
  toIncidentRecord,
  toRuleRecord,
  toTransitionRecord,
  parseJsonObject,
} from './alarm.repositories';
import { DuplicateError } from './app.repositories';

/** A float parameter (a JS integer would otherwise be bound as int; null needs a type too). */
const flt = (value: number | null): TypedParam => ({ type: () => sql.Float(), value });
/** An int parameter (null needs a type too). */
const int = (value: number | null): TypedParam => ({ type: () => sql.Int(), value });
/** A datetime2(6) parameter (null needs a type too). */
const dt = (value: Date | null): TypedParam => ({ type: () => sql.DateTime2(6), value });

const MS: SqlDialect = {
  ph: (n) => `@p${n}`,
  tbl: (name) => `app.${name}`,
  falseLit: '0',
  timeCol: '[time]',
  text: (v) => nv(v),
  float: (v) => flt(v),
  inList: (col, values, add) => `${col} IN (${values.map((v) => add(v)).join(', ')})`,
  // Fixed width like PG (always 6 fraction digits): style 126 drops a zero fraction, so the first 19 characters
  // (to the second) are taken from it and the microseconds are padded. Style 127 reads the trailing Z back.
  tsKey: (e) =>
    `CONVERT(varchar(19), ${e}, 126) + '.' + RIGHT('000000' + CAST(DATEPART(microsecond, ${e}) AS varchar(6)), 6) + 'Z'`,
  tsParam: (ph) => `CONVERT(datetime2(6), ${ph}, 127)`,
};
const ALARM_SELECT_COLS = alarmSelectCols(MS);

/** 2627 unique constraint, 2601 unique index. */
const isUniqueViolation = (err: unknown): boolean => {
  const n = (err as { number?: number }).number;
  return n === 2627 || n === 2601;
};

const TRANSITION_COLS = TRANSITION_SELECT_COLS('[time]', 'CAST(id AS varchar(20))');
const TRANSITION_OUT = `CAST(inserted.id AS varchar(20)) AS id, inserted.alarm_id, inserted.site_id,
  inserted.[time] AS time, inserted.kind, inserted.value, inserted.actor_id, inserted.actor_name, inserted.note`;

const transitionParams = (t: NewTransitionInput): MssqlParam[] => [
  t.alarmId,
  t.siteId,
  t.at,
  t.kind,
  flt(t.value ?? null),
  t.actorId ?? null,
  nv(t.actorName ?? null),
  nv(t.note ?? null),
];

async function insertTransition(tx: MssqlTx, t: NewTransitionInput): Promise<void> {
  await tx.execute(
    `INSERT INTO app.alarm_transition (alarm_id, site_id, [time], kind, value, actor_id, actor_name, note)
     VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8)`,
    transitionParams(t),
  );
}

// -------------------------------------------------------------------------------------------------- rules

export class MssqlAlarmRuleRepository implements AlarmRuleRepository {
  constructor(private readonly db: MssqlAppDb) {}

  async list(siteId: string, opts: { enabledOnly?: boolean } = {}): Promise<AlarmRuleRecord[]> {
    const rows = await this.db.query<RuleRow>(
      `SELECT ${RULE_SELECT_COLS} FROM app.alarm_rule
        WHERE site_id = @p1 AND deleted_at IS NULL AND (@p2 = 0 OR enabled = 1)
        ORDER BY created_at, id`,
      [siteId, opts.enabledOnly ?? false],
    );
    return rows.map(toRuleRecord);
  }

  async get(id: string): Promise<AlarmRuleRecord | null> {
    const rows = await this.db.query<RuleRow>(
      `SELECT ${RULE_SELECT_COLS} FROM app.alarm_rule WHERE id = @p1 AND deleted_at IS NULL`,
      [id],
    );
    return rows[0] ? toRuleRecord(rows[0]) : null;
  }

  private async getAny(id: string): Promise<AlarmRuleRecord | null> {
    const rows = await this.db.query<RuleRow>(
      `SELECT ${RULE_SELECT_COLS} FROM app.alarm_rule WHERE id = @p1`,
      [id],
    );
    return rows[0] ? toRuleRecord(rows[0]) : null;
  }

  async create(r: NewAlarmRuleInput): Promise<AlarmRuleRecord> {
    const id = r.id ?? randomUUID();
    try {
      await this.db.execute(
        `INSERT INTO app.alarm_rule (id, site_id, name, kind, category, enabled, priority, scope_node_id, params,
                                     raise_delay_s, clear_delay_s, doc, is_system_override, revision, created_by,
                                     created_at, updated_at)
         VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9, @p10, @p11, @p12, @p13, 1, @p14, @p15, @p15)`,
        [
          id,
          r.siteId,
          nv(r.name),
          r.kind,
          r.category,
          r.enabled ?? true,
          r.priority,
          r.scopeNodeId ?? '',
          json(r.params ?? {}),
          r.raiseDelayS ?? 0,
          r.clearDelayS ?? 0,
          r.doc === null ? nv(null) : json(r.doc),
          r.isSystemOverride ?? false,
          nv(r.createdBy ?? null),
          r.at,
        ],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw new DuplicateError('alarm rule exists');
      throw err;
    }
    return (await this.get(id)) as AlarmRuleRecord;
  }

  async update(
    id: string,
    patch: AlarmRulePatchInput,
    expectedRevision: number | null,
    at: Date,
  ): Promise<RuleWriteResult> {
    const params: MssqlParam[] = [id, at, int(expectedRevision)];
    const sets = ['revision = revision + 1', 'updated_at = @p2'];
    const set = (col: string, v: MssqlParam): void => {
      params.push(v);
      sets.push(`${col} = @p${params.length}`);
    };
    if (patch.name !== undefined) set('name', nv(patch.name));
    if (patch.category !== undefined) set('category', patch.category);
    if (patch.enabled !== undefined) set('enabled', patch.enabled);
    if (patch.priority !== undefined) set('priority', patch.priority);
    if (patch.scopeNodeId !== undefined) set('scope_node_id', patch.scopeNodeId ?? '');
    if (patch.params !== undefined) set('params', json(patch.params));
    if (patch.raiseDelayS !== undefined) set('raise_delay_s', patch.raiseDelayS);
    if (patch.clearDelayS !== undefined) set('clear_delay_s', patch.clearDelayS);
    if (patch.doc !== undefined) set('doc', json(patch.doc));
    const n = await this.db.execute(
      `UPDATE app.alarm_rule SET ${sets.join(', ')}
        WHERE id = @p1 AND deleted_at IS NULL AND (@p3 IS NULL OR revision = @p3)`,
      params,
    );
    return this.writeResult(id, n);
  }

  async softDelete(
    id: string,
    expectedRevision: number | null,
    at: Date,
  ): Promise<RuleWriteResult> {
    const n = await this.db.execute(
      `UPDATE app.alarm_rule SET deleted_at = @p2, updated_at = @p2, revision = revision + 1
        WHERE id = @p1 AND deleted_at IS NULL AND (@p3 IS NULL OR revision = @p3)`,
      [id, at, int(expectedRevision)],
    );
    if (n > 0) return { kind: 'ok', record: (await this.getAny(id)) as AlarmRuleRecord };
    return this.writeResult(id, 0);
  }

  private async writeResult(id: string, affected: number): Promise<RuleWriteResult> {
    const cur = await this.get(id);
    if (!cur) return { kind: 'not_found' };
    return affected > 0
      ? { kind: 'ok', record: cur }
      : { kind: 'conflict', currentRevision: cur.revision };
  }

  async listSystemOverrides(siteId: string): Promise<AlarmRuleRecord[]> {
    const rows = await this.db.query<RuleRow>(
      `SELECT ${RULE_SELECT_COLS} FROM app.alarm_rule
        WHERE site_id = @p1 AND is_system_override = 1 AND deleted_at IS NULL ORDER BY name, created_at, id`,
      [siteId],
    );
    return rows.map(toRuleRecord);
  }

  async setSystemOverride(
    siteId: string,
    key: string,
    change: SystemOverrideInput,
  ): Promise<AlarmRuleRecord> {
    const id = await this.db.transaction(async (tx) => {
      const found = await tx.query<{ id: string }>(
        `SELECT TOP (1) id FROM app.alarm_rule
          WHERE site_id = @p1 AND is_system_override = 1 AND kind = 'system' AND name = @p2 AND deleted_at IS NULL
          ORDER BY created_at, id`,
        [siteId, nv(key)],
      );
      if (found[0]) {
        await tx.execute(
          `UPDATE app.alarm_rule SET enabled = COALESCE(@p2, enabled), priority = COALESCE(@p3, priority),
                  revision = revision + 1, updated_at = @p4
            WHERE id = @p1`,
          [
            found[0].id,
            change.enabled === undefined
              ? ({ type: () => sql.Bit(), value: null } as TypedParam)
              : change.enabled,
            change.priority ?? null,
            change.at,
          ],
        );
        return found[0].id;
      }
      const newId = randomUUID();
      await tx.execute(
        `INSERT INTO app.alarm_rule (id, site_id, name, kind, category, enabled, priority, scope_node_id, params,
                                     raise_delay_s, clear_delay_s, doc, is_system_override, revision, created_by,
                                     created_at, updated_at)
         VALUES (@p1, @p2, @p3, 'system', 'system_health', @p4, @p5, '', N'{}', 0, 0, @p6, 1, 1, @p7, @p8, @p8)`,
        [
          newId,
          siteId,
          nv(key),
          change.enabled ?? true,
          change.priority ?? 'medium',
          json({ schemaVersion: 1, type: 'system', systemRuleKey: key, override: true }),
          nv(change.by),
          change.at,
        ],
      );
      return newId;
    });
    return (await this.get(id)) as AlarmRuleRecord;
  }
}

// ------------------------------------------------------------------------------------- alarm instances

export class MssqlAlarmInstanceRepository implements AlarmInstanceRepository {
  constructor(private readonly db: MssqlAppDb) {}

  async get(id: string): Promise<AlarmInstanceRecord | null> {
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_SELECT_COLS} FROM app.alarm a WHERE a.id = @p1`,
      [id],
    );
    return rows[0] ? toAlarmInstance(rows[0]) : null;
  }

  private async findActive(i: AlarmPickupInput): Promise<AlarmInstanceRecord | null> {
    const byRule = i.ruleId === null ? 'a.rule_id IS NULL' : 'a.rule_id = @p3';
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_SELECT_COLS} FROM app.alarm a
        WHERE ${byRule} AND a.device_id = @p1 AND a.level = @p2 AND a.state = 'active'`,
      i.ruleId === null ? [i.deviceId, i.level] : [i.deviceId, i.level, i.ruleId],
    );
    return rows[0] ? toAlarmInstance(rows[0]) : null;
  }

  async pickup(i: AlarmPickupInput): Promise<AlarmPickupResult> {
    const extreme = i.extremeValue === undefined ? i.value : i.extremeValue;
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.findActive(i);
      if (existing) {
        const rearm = i.rearm === true && existing.acknowledgedAt !== null;
        const bump = rearm || existing.priority !== i.priority;
        await this.db.transaction(async (tx) => {
          await tx.execute(
            `UPDATE app.alarm SET last_value = @p2, last_pickup_at = @p3, priority = @p4, threshold = @p5,
                    rule_revision = @p6,
                    acknowledged_at = CASE WHEN @p7 = 1 THEN NULL ELSE acknowledged_at END,
                    acknowledged_by = CASE WHEN @p7 = 1 THEN NULL ELSE acknowledged_by END,
                    ack_note = CASE WHEN @p7 = 1 THEN NULL ELSE ack_note END,
                    revision = revision + @p8,
                    detail = CASE WHEN @p9 IS NULL THEN detail
                                  ELSE JSON_MODIFY(COALESCE(detail, N'{}'), '$.ruleName', @p9) END
              WHERE id = @p1 AND state = 'active'`,
            [
              existing.id,
              flt(i.value),
              i.at,
              i.priority,
              flt(i.setpoint),
              i.ruleRevision,
              rearm,
              bump ? 1 : 0,
              typeof i.detail?.['ruleName'] === 'string' ? i.detail['ruleName'] : null,
            ],
          );
          if (rearm) {
            await insertTransition(tx, {
              alarmId: existing.id,
              siteId: i.siteId,
              kind: 'pickup',
              value: i.value,
              at: i.at,
            });
          }
        });
        return { kind: 'existing', alarm: (await this.get(existing.id)) as AlarmInstanceRecord };
      }
      const id = i.id ?? randomUUID();
      try {
        await this.db.transaction(async (tx) => {
          await tx.execute(
            `INSERT INTO app.alarm (id, site_id, rule_id, rule_revision, kind, level, category, device_id, tag_key,
                                    priority, state, started_at, last_pickup_at, peak_value, last_value, threshold,
                                    unit, direction, detail, extreme_value, extreme_at, extreme_phase, revision)
             VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9, @p10, 'active', @p11, @p11, @p12, @p13, @p14,
                     @p15, @p16, @p17, @p12, @p18, @p19, 1)`,
            [
              id,
              i.siteId,
              i.ruleId,
              i.ruleRevision,
              i.kind,
              i.level,
              i.category,
              i.deviceId,
              i.tagKey,
              i.priority,
              i.at,
              flt(extreme),
              flt(i.value),
              flt(i.setpoint),
              i.unit ?? '',
              i.direction,
              json(i.detail ?? {}),
              dt(extreme === null ? null : i.at),
              i.extremePhase ?? null,
            ],
          );
          await insertTransition(tx, {
            alarmId: id,
            siteId: i.siteId,
            kind: 'pickup',
            value: i.value,
            at: i.at,
          });
        });
        return { kind: 'opened', alarm: (await this.get(id)) as AlarmInstanceRecord };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // lost a race against another pick-up of the same key: take the existing-row path
      }
    }
    throw new DuplicateError('alarm pick-up kept racing');
  }

  async dropout(
    id: string,
    at: Date,
    lastValue: number | null,
    clearReason?: string,
  ): Promise<AlarmInstanceRecord | null> {
    const ok = await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE app.alarm SET state = 'cleared', cleared_at = @p2, last_value = COALESCE(@p3, last_value),
                detail = CASE WHEN @p4 IS NULL THEN detail ELSE JSON_MODIFY(detail, '$.clearReason', @p4) END,
                revision = revision + 1
         OUTPUT inserted.site_id AS site_id
          WHERE id = @p1 AND state = 'active'`,
        [id, at, flt(lastValue), nv(clearReason ?? null)],
      );
      if (!rows[0]) return false;
      await insertTransition(tx, {
        alarmId: id,
        siteId: rows[0].site_id,
        kind: 'dropout',
        value: lastValue,
        at,
      });
      return true;
    });
    return ok ? this.get(id) : null;
  }

  async touch(id: string, lastValue: number | null): Promise<void> {
    await this.db.execute(
      `UPDATE app.alarm SET last_value = @p2 WHERE id = @p1 AND state = 'active'`,
      [id, flt(lastValue)],
    );
  }

  async recordExtreme(
    id: string,
    e: { value: number; phase: AlarmExtremePhaseDb | null; at: Date },
    opts?: { transition?: boolean },
  ): Promise<AlarmInstanceRecord | null> {
    const ok = await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE app.alarm SET extreme_value = @p2, peak_value = @p2, extreme_at = @p3, extreme_phase = @p4
         OUTPUT inserted.site_id AS site_id
          WHERE id = @p1 AND state = 'active'`,
        [id, flt(e.value), e.at, e.phase],
      );
      if (!rows[0]) return false;
      if (opts?.transition !== false) {
        await insertTransition(tx, {
          alarmId: id,
          siteId: rows[0].site_id,
          kind: 'extreme',
          value: e.value,
          at: e.at,
        });
      }
      return true;
    });
    return ok ? this.get(id) : null;
  }

  async ack(
    id: string,
    actor: AckActor,
    expectedRevision: number | null,
  ): Promise<AlarmAckOutcome> {
    const done = await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE app.alarm SET acknowledged_at = @p2, acknowledged_by = @p3, ack_note = @p4, revision = revision + 1
         OUTPUT inserted.site_id AS site_id
          WHERE id = @p1 AND acknowledged_at IS NULL AND (@p5 IS NULL OR revision = @p5)`,
        [id, actor.at, nv(actor.by), nv(actor.note), int(expectedRevision)],
      );
      if (!rows[0]) return false;
      await insertTransition(tx, {
        alarmId: id,
        siteId: rows[0].site_id,
        kind: 'ack',
        actorId: actor.actorId,
        actorName: actor.by,
        note: actor.note,
        at: actor.at,
      });
      return true;
    });
    const alarm = await this.get(id);
    if (!alarm) return { kind: 'not_found' };
    if (done) return { kind: 'ok', alarm };
    // Already acknowledged wins over a stale revision: the caller's intent is satisfied.
    if (alarm.acknowledgedAt !== null) return { kind: 'already', alarm };
    if (expectedRevision !== null && alarm.revision !== expectedRevision) {
      return { kind: 'conflict', currentRevision: alarm.revision };
    }
    return { kind: 'already', alarm };
  }

  async ackMany(
    items: ReadonlyArray<{ id: string; expectedRevision?: number | null }>,
    actor: AckActor,
  ): Promise<AlarmAckOutcome[]> {
    const out: AlarmAckOutcome[] = [];
    for (const it of items) out.push(await this.ack(it.id, actor, it.expectedRevision ?? null));
    return out;
  }

  async shelve(
    id: string,
    s: { until: Date; by: string; note: string; actorId: string | null; at: Date },
  ): Promise<AlarmInstanceRecord | null> {
    const ok = await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE app.alarm SET shelved_until = @p2, shelved_by = @p3, shelve_note = @p4, revision = revision + 1
         OUTPUT inserted.site_id AS site_id
          WHERE id = @p1`,
        [id, s.until, nv(s.by), nv(s.note)],
      );
      if (!rows[0]) return false;
      await insertTransition(tx, {
        alarmId: id,
        siteId: rows[0].site_id,
        kind: 'shelve',
        actorId: s.actorId,
        actorName: s.by,
        note: s.note,
        at: s.at,
      });
      return true;
    });
    return ok ? this.get(id) : null;
  }

  async unshelve(
    id: string,
    at: Date,
    actor?: { by: string | null; actorId: string | null },
  ): Promise<AlarmInstanceRecord | null> {
    await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE app.alarm SET shelved_until = NULL, shelved_by = NULL, shelve_note = NULL, revision = revision + 1
         OUTPUT inserted.site_id AS site_id
          WHERE id = @p1 AND shelved_until IS NOT NULL`,
        [id],
      );
      if (rows[0]) {
        await insertTransition(tx, {
          alarmId: id,
          siteId: rows[0].site_id,
          kind: 'unshelve',
          actorId: actor?.actorId ?? null,
          actorName: actor?.by ?? null,
          at,
        });
      }
    });
    return this.get(id);
  }

  async setSuppressed(
    id: string,
    suppressed: boolean,
    at: Date,
  ): Promise<AlarmInstanceRecord | null> {
    await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE app.alarm SET suppressed = @p2, revision = revision + 1
         OUTPUT inserted.site_id AS site_id
          WHERE id = @p1 AND suppressed <> @p2`,
        [id, suppressed],
      );
      if (rows[0]) {
        await insertTransition(tx, {
          alarmId: id,
          siteId: rows[0].site_id,
          kind: suppressed ? 'suppress' : 'unsuppress',
          at,
        });
      }
    });
    return this.get(id);
  }

  async setChattering(id: string, chattering: boolean): Promise<void> {
    await this.db.execute(`UPDATE app.alarm SET chattering = @p2 WHERE id = @p1`, [id, chattering]);
  }

  async setDetail(id: string, patch: Record<string, unknown>): Promise<void> {
    const rows = await this.db.query<{ detail: unknown }>(
      `SELECT detail FROM app.alarm WHERE id = @p1`,
      [id],
    );
    if (!rows[0]) return;
    await this.db.execute(`UPDATE app.alarm SET detail = @p2 WHERE id = @p1`, [
      id,
      json({ ...parseJsonObject(rows[0].detail), ...patch }),
    ]);
  }

  async occurrences(id: string): Promise<number> {
    const rows = await this.db.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM app.alarm b JOIN app.alarm a ON a.id = @p1
        WHERE b.device_id = a.device_id AND b.level = a.level
          AND (b.rule_id = a.rule_id OR (b.rule_id IS NULL AND a.rule_id IS NULL))`,
      [id],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async pickupCounts(ids: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (ids.length === 0) return out;
    const rows = await this.db.query<{ id: string; n: number }>(
      `SELECT a.id AS id, COUNT(t.id) AS n FROM app.alarm a
         LEFT JOIN app.alarm_transition t ON t.alarm_id = a.id AND t.kind = 'pickup'
        WHERE a.id IN (${ids.map((_, i) => `@p${i + 1}`).join(', ')}) GROUP BY a.id`,
      [...ids],
    );
    for (const r of rows) out.set(r.id, Math.max(1, Number(r.n)));
    return out;
  }

  async occurrenceCounts(
    siteId: string,
    opts: { deviceIds?: readonly string[] } = {},
  ): Promise<Map<string, number>> {
    const params: unknown[] = [siteId];
    let devices = '';
    if (opts.deviceIds !== undefined) {
      devices =
        ' AND ' +
        (opts.deviceIds.length
          ? MS.inList('device_id', opts.deviceIds, (v) => (params.push(v), `@p${params.length}`))
          : '1 = 0');
    }
    const rows = await this.db.query<{
      rule_id: string | null;
      device_id: string;
      level: string;
      n: number;
    }>(
      `SELECT rule_id AS rule_id, device_id, level, COUNT(*) AS n FROM app.alarm
        WHERE site_id = @p1${devices} GROUP BY rule_id, device_id, level`,
      params as never,
    );
    return new Map(rows.map((r) => [`${r.rule_id ?? ''}|${r.device_id}|${r.level}`, Number(r.n)]));
  }

  async listActive(siteId: string): Promise<AlarmInstanceRecord[]> {
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_SELECT_COLS} FROM app.alarm a WHERE a.site_id = @p1 AND a.state = 'active'
        ORDER BY ${PICKUP_TS} DESC, a.id DESC`,
      [siteId],
    );
    return rows.map(toAlarmInstance);
  }

  async list(siteId: string, f: AlarmListFilter): Promise<AlarmListPage> {
    const limit = clampLimit(f.limit);
    const { where, params, joinRule } = buildAlarmWhere(MS, siteId, f, f.now ?? new Date());
    params.push(limit + 1);
    const rows = await this.db.query<AlarmRow>(
      `SELECT TOP (@p${params.length}) ${ALARM_SELECT_COLS} FROM app.alarm a
         ${joinRule ? 'LEFT JOIN app.alarm_rule r ON r.id = a.rule_id' : ''}
        WHERE ${where.join(' AND ')}
        ORDER BY ${alarmOrderBy(f)}`,
      params as MssqlParam[],
    );
    const items = rows.slice(0, limit).map(toAlarmInstance);
    const last = items[items.length - 1];
    const lastRow = rows[items.length - 1];
    return {
      items,
      next:
        rows.length > limit && last && lastRow
          ? {
              lastPickupAt: last.lastPickupAt,
              lastPickupKey: last.lastPickupKey,
              startedKey: lastRow.started_key,
              id: last.id,
            }
          : null,
    };
  }

  async counts(siteId: string, now: Date = new Date()): Promise<AlarmCountsDto> {
    const rows = await this.db.query<Record<string, unknown>>(countsSql(MS), [siteId, now]);
    return toCounts(rows[0]);
  }

  async appendTransition(t: NewTransitionInput): Promise<AlarmTransitionRecord> {
    const rows = await this.db.query<TransitionRow>(
      `INSERT INTO app.alarm_transition (alarm_id, site_id, [time], kind, value, actor_id, actor_name, note)
       OUTPUT ${TRANSITION_OUT}
       VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8)`,
      transitionParams(t),
    );
    return toTransitionRecord(rows[0] as TransitionRow);
  }

  async history(q: TransitionQuery): Promise<AlarmTransitionPageRecord> {
    const limit = clampLimit(q.limit);
    const params: MssqlParam[] = [];
    const add = (v: MssqlParam): string => {
      params.push(v);
      return `@p${params.length}`;
    };
    const where = [`site_id = ${add(q.siteId)}`];
    if (q.alarmId) where.push(`alarm_id = ${add(q.alarmId)}`);
    if (q.kinds?.length) where.push(MS.inList('kind', q.kinds, (v) => add(v as string)));
    if (q.from) where.push(`[time] >= ${add(q.from)}`);
    if (q.to) where.push(`[time] < ${add(q.to)}`);
    if (q.after) {
      const t = add(q.after.time);
      where.push(`([time] < ${t} OR ([time] = ${t} AND id < ${add(big(q.after.id))}))`);
    }
    const lim = add(limit + 1);
    const rows = await this.db.query<TransitionRow>(
      `SELECT TOP (${lim}) ${TRANSITION_COLS} FROM app.alarm_transition
        WHERE ${where.join(' AND ')} ORDER BY [time] DESC, id DESC`,
      params,
    );
    const items = rows.slice(0, limit).map(toTransitionRecord);
    const last = items[items.length - 1];
    return { items, next: rows.length > limit && last ? { time: last.time, id: last.id } : null };
  }
}

// ------------------------------------------------------------------------------------------- incidents

async function recomputeIncident(tx: MssqlTx, incidentId: string): Promise<void> {
  const agg = await tx.query<{ n: number; d: number; m: number | null }>(
    `SELECT COUNT(*) AS n, COUNT(DISTINCT device_id) AS d, MAX(${PRIORITY_RANK_CASE}) AS m
       FROM app.alarm WHERE incident_id = @p1`,
    [incidentId],
  );
  const a = agg[0];
  await tx.execute(
    `UPDATE app.incident SET alarm_count = @p2, device_count = @p3, max_priority = @p4 WHERE id = @p1`,
    [incidentId, Number(a?.n ?? 0), Number(a?.d ?? 0), priorityFromRank(a?.m ?? null)],
  );
}

export class MssqlIncidentRepository implements IncidentRepository {
  constructor(private readonly db: MssqlAppDb) {}

  private async getRecord(id: string): Promise<IncidentRecord | null> {
    const rows = await this.db.query<IncidentRow>(
      `SELECT ${INCIDENT_SELECT_COLS} FROM app.incident WHERE id = @p1`,
      [id],
    );
    return rows[0] ? toIncidentRecord(rows[0]) : null;
  }

  async create(i: {
    id?: string;
    siteId: string;
    signature: string;
    category: IncidentRecord['category'];
    title: string;
    startedAt: Date;
    maxPriority: IncidentRecord['maxPriority'];
  }): Promise<IncidentRecord> {
    const id = i.id ?? randomUUID();
    await this.db.execute(
      `INSERT INTO app.incident (id, site_id, signature, category, title, started_at, max_priority, alarm_count, device_count)
       VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, 0, 0)`,
      [id, i.siteId, i.signature, i.category, nv(i.title), i.startedAt, i.maxPriority],
    );
    return (await this.getRecord(id)) as IncidentRecord;
  }

  async attach(
    incidentId: string,
    alarmId: string,
    title?: string,
  ): Promise<IncidentRecord | null> {
    const ok = await this.db.transaction(async (tx) => {
      const inc = await tx.query<{ id: string }>(`SELECT id FROM app.incident WHERE id = @p1`, [
        incidentId,
      ]);
      const prev = await tx.query<{ incident_id: string | null }>(
        `SELECT incident_id FROM app.alarm WHERE id = @p1`,
        [alarmId],
      );
      if (!inc[0] || !prev[0]) return false;
      await tx.execute(`UPDATE app.alarm SET incident_id = @p2 WHERE id = @p1`, [
        alarmId,
        incidentId,
      ]);
      await recomputeIncident(tx, incidentId);
      const old = prev[0].incident_id;
      if (old && old !== incidentId) await recomputeIncident(tx, old);
      if (title !== undefined) {
        await tx.execute(`UPDATE app.incident SET title = @p2 WHERE id = @p1`, [
          incidentId,
          nv(title),
        ]);
      }
      return true;
    });
    return ok ? this.getRecord(incidentId) : null;
  }

  async close(id: string, endedAt: Date): Promise<IncidentRecord | null> {
    await this.db.execute(
      `UPDATE app.incident SET ended_at = @p2 WHERE id = @p1 AND ended_at IS NULL`,
      [id, endedAt],
    );
    return this.getRecord(id);
  }

  async find(id: string): Promise<IncidentRecord | null> {
    return this.getRecord(id);
  }

  async get(id: string): Promise<IncidentDetailRecord | null> {
    const rec = await this.getRecord(id);
    if (!rec) return null;
    const ids = await this.db.query<{ id: string }>(
      `SELECT id FROM app.alarm WHERE incident_id = @p1 ORDER BY started_at, id`,
      [id],
    );
    return { ...rec, alarmIds: ids.map((r) => r.id) };
  }

  async listOpen(siteId: string): Promise<IncidentRecord[]> {
    const rows = await this.db.query<IncidentRow>(
      `SELECT ${INCIDENT_SELECT_COLS} FROM app.incident WHERE site_id = @p1 AND ended_at IS NULL
        ORDER BY started_at DESC, id DESC`,
      [siteId],
    );
    return rows.map(toIncidentRecord);
  }

  async list(siteId: string, f: IncidentListFilter): Promise<IncidentPage> {
    const limit = clampLimit(f.limit);
    const params: MssqlParam[] = [];
    const add = (v: MssqlParam): string => {
      params.push(v);
      return `@p${params.length}`;
    };
    const where = [`site_id = ${add(siteId)}`];
    if (f.open === true) where.push('ended_at IS NULL');
    if (f.open === false) where.push('ended_at IS NOT NULL');
    if (f.from) where.push(`started_at >= ${add(f.from)}`);
    if (f.to) where.push(`started_at < ${add(f.to)}`);
    if (f.after) {
      const t = add(f.after.startedAt);
      where.push(`(started_at < ${t} OR (started_at = ${t} AND id < ${add(f.after.id)}))`);
    }
    const lim = add(limit + 1);
    const rows = await this.db.query<IncidentRow>(
      `SELECT TOP (${lim}) ${INCIDENT_SELECT_COLS} FROM app.incident WHERE ${where.join(' AND ')}
        ORDER BY started_at DESC, id DESC`,
      params,
    );
    const items = rows.slice(0, limit).map(toIncidentRecord);
    const last = items[items.length - 1];
    return {
      items,
      next: rows.length > limit && last ? { startedAt: last.startedAt, id: last.id } : null,
    };
  }
}

/** The alarm v2 repositories on one SQL Server pool. */
export class MssqlAlarmRepositories {
  readonly rules: AlarmRuleRepository;
  readonly instances: AlarmInstanceRepository;
  readonly incidents: IncidentRepository;

  constructor(db: MssqlAppDb) {
    this.rules = new MssqlAlarmRuleRepository(db);
    this.instances = new MssqlAlarmInstanceRepository(db);
    this.incidents = new MssqlIncidentRepository(db);
  }
}
