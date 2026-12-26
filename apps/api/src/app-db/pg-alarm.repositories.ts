import { randomUUID } from 'node:crypto';
import { AlarmCountsDto, AlarmTransitionKind } from '@qtech-ems/contracts';
import { AppDbService, AppTx } from './app-db.service';
import {
  AckActor,
  AlarmAckOutcome,
  AlarmExtremePhaseDb,
  AlarmInstanceRecord,
  AlarmInstanceRepository,
  AlarmListFilter,
  AlarmListPage,
  AlarmPickupInput,
  AlarmPeak,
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
} from './alarm.repositories';
import { DuplicateError } from './app.repositories';

const PG: SqlDialect = {
  ph: (n) => `$${n}`,
  tbl: (name) => name,
  falseLit: 'false',
  timeCol: 'time',
  text: (v) => v,
  float: (v) => v,
  inList: (col, values, add) => `${col} = ANY(${add([...values])}::text[])`,
  tsKey: (e) => `to_char(${e} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  tsParam: (ph) => `${ph}::timestamptz`,
};
const ALARM_SELECT_COLS = alarmSelectCols(PG);
const PG_INCIDENT_COLS = `${INCIDENT_SELECT_COLS}, end_approximate`;

/** 23505 = unique_violation. */
const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === '23505';

const TRANSITION_COLS = TRANSITION_SELECT_COLS('time', 'id::text');

async function insertTransition(tx: AppTx, t: NewTransitionInput): Promise<void> {
  await tx.execute(
    `INSERT INTO alarm_transition (alarm_id, site_id, time, kind, value, actor_id, actor_name, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      t.alarmId,
      t.siteId,
      t.at,
      t.kind,
      t.value ?? null,
      t.actorId ?? null,
      t.actorName ?? null,
      t.note ?? null,
    ],
  );
}

// -------------------------------------------------------------------------------------------------- rules

export class PgAlarmRuleRepository implements AlarmRuleRepository {
  constructor(private readonly db: AppDbService) {}

  async list(siteId: string, opts: { enabledOnly?: boolean } = {}): Promise<AlarmRuleRecord[]> {
    const rows = await this.db.query<RuleRow>(
      `SELECT ${RULE_SELECT_COLS} FROM alarm_rule
        WHERE site_id = $1 AND deleted_at IS NULL AND ($2::boolean IS NOT TRUE OR enabled)
        ORDER BY created_at, id`,
      [siteId, opts.enabledOnly ?? false],
    );
    return rows.map(toRuleRecord);
  }

  async get(id: string): Promise<AlarmRuleRecord | null> {
    const rows = await this.db.query<RuleRow>(
      `SELECT ${RULE_SELECT_COLS} FROM alarm_rule WHERE id = $1 AND deleted_at IS NULL`,
      [id],
    );
    return rows[0] ? toRuleRecord(rows[0]) : null;
  }

  private async getAny(id: string): Promise<AlarmRuleRecord | null> {
    const rows = await this.db.query<RuleRow>(
      `SELECT ${RULE_SELECT_COLS} FROM alarm_rule WHERE id = $1`,
      [id],
    );
    return rows[0] ? toRuleRecord(rows[0]) : null;
  }

  async create(r: NewAlarmRuleInput): Promise<AlarmRuleRecord> {
    const id = r.id ?? randomUUID();
    try {
      await this.db.execute(
        `INSERT INTO alarm_rule (id, site_id, name, kind, category, enabled, priority, scope_node_id, params,
                                 raise_delay_s, clear_delay_s, doc, is_system_override, revision, created_by,
                                 created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12::jsonb, $13, 1, $14, $15, $15)`,
        [
          id,
          r.siteId,
          r.name,
          r.kind,
          r.category,
          r.enabled ?? true,
          r.priority,
          r.scopeNodeId ?? '',
          JSON.stringify(r.params ?? {}),
          r.raiseDelayS ?? 0,
          r.clearDelayS ?? 0,
          r.doc === null ? null : JSON.stringify(r.doc),
          r.isSystemOverride ?? false,
          r.createdBy ?? null,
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
    const params: unknown[] = [id, at, expectedRevision];
    const sets = ['revision = revision + 1', 'updated_at = $2'];
    const set = (col: string, v: unknown, cast = ''): void => {
      params.push(v);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (patch.name !== undefined) set('name', patch.name);
    if (patch.category !== undefined) set('category', patch.category);
    if (patch.enabled !== undefined) set('enabled', patch.enabled);
    if (patch.priority !== undefined) set('priority', patch.priority);
    if (patch.scopeNodeId !== undefined) set('scope_node_id', patch.scopeNodeId ?? '');
    if (patch.params !== undefined) set('params', JSON.stringify(patch.params), '::jsonb');
    if (patch.raiseDelayS !== undefined) set('raise_delay_s', patch.raiseDelayS);
    if (patch.clearDelayS !== undefined) set('clear_delay_s', patch.clearDelayS);
    if (patch.doc !== undefined) set('doc', JSON.stringify(patch.doc), '::jsonb');
    const n = await this.db.execute(
      `UPDATE alarm_rule SET ${sets.join(', ')}
        WHERE id = $1 AND deleted_at IS NULL AND ($3::int IS NULL OR revision = $3::int)`,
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
      `UPDATE alarm_rule SET deleted_at = $2, updated_at = $2, revision = revision + 1
        WHERE id = $1 AND deleted_at IS NULL AND ($3::int IS NULL OR revision = $3::int)`,
      [id, at, expectedRevision],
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
      `SELECT ${RULE_SELECT_COLS} FROM alarm_rule
        WHERE site_id = $1 AND is_system_override AND deleted_at IS NULL ORDER BY name, created_at, id`,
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
        `SELECT id FROM alarm_rule
          WHERE site_id = $1 AND is_system_override AND kind = 'system' AND name = $2 AND deleted_at IS NULL
          ORDER BY created_at, id LIMIT 1`,
        [siteId, key],
      );
      if (found[0]) {
        await tx.execute(
          `UPDATE alarm_rule SET enabled = COALESCE($2, enabled), priority = COALESCE($3, priority),
                  revision = revision + 1, updated_at = $4
            WHERE id = $1`,
          [found[0].id, change.enabled ?? null, change.priority ?? null, change.at],
        );
        return found[0].id;
      }
      const newId = randomUUID();
      await tx.execute(
        `INSERT INTO alarm_rule (id, site_id, name, kind, category, enabled, priority, scope_node_id, params,
                                 raise_delay_s, clear_delay_s, doc, is_system_override, revision, created_by,
                                 created_at, updated_at)
         VALUES ($1, $2, $3, 'system', 'system_health', $4, $5, '', '{}'::jsonb, 0, 0, $6::jsonb, true, 1, $7, $8, $8)`,
        [
          newId,
          siteId,
          key,
          change.enabled ?? true,
          change.priority ?? 'medium',
          JSON.stringify({ schemaVersion: 1, type: 'system', systemRuleKey: key, override: true }),
          change.by,
          change.at,
        ],
      );
      return newId;
    });
    return (await this.get(id)) as AlarmRuleRecord;
  }
}

// ------------------------------------------------------------------------------------- alarm instances

/** True when the alarm already has this history line (a kind happens to one alarm once at one time). */
async function hasTransition(
  tx: AppTx,
  alarmId: string,
  kind: AlarmTransitionKind,
  at: Date,
): Promise<boolean> {
  const rows = await tx.query(
    `SELECT 1 AS one FROM alarm_transition WHERE alarm_id = $1 AND kind = $2 AND time = $3 LIMIT 1`,
    [alarmId, kind, at],
  );
  return rows.length > 0;
}

export class PgAlarmInstanceRepository implements AlarmInstanceRepository {
  constructor(private readonly db: AppDbService) {}

  async get(id: string): Promise<AlarmInstanceRecord | null> {
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_SELECT_COLS} FROM alarm a WHERE a.id = $1`,
      [id],
    );
    return rows[0] ? toAlarmInstance(rows[0]) : null;
  }

  private async findActive(i: AlarmPickupInput): Promise<AlarmInstanceRecord | null> {
    const byRule = i.ruleId === null ? 'a.rule_id IS NULL' : 'a.rule_id = $3::uuid';
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_SELECT_COLS} FROM alarm a
        WHERE ${byRule} AND a.device_id = $1 AND a.level = $2 AND a.state = 'active'`,
      i.ruleId === null ? [i.deviceId, i.level] : [i.deviceId, i.level, i.ruleId],
    );
    return rows[0] ? toAlarmInstance(rows[0]) : null;
  }

  async pickup(i: AlarmPickupInput): Promise<AlarmPickupResult> {
    const extreme = i.extremeValue === undefined ? i.value : i.extremeValue;
    let id = i.id ?? randomUUID();
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.findActive(i);
      if (existing) {
        const bump =
          (i.rearm === true && existing.acknowledgedAt !== null) ||
          existing.priority !== i.priority;
        await this.db.transaction(async (tx) => {
          await tx.execute(
            `UPDATE alarm SET last_value = $2, last_pickup_at = $3, priority = $4, threshold = $5, rule_revision = $6,
                    acknowledged_at = CASE WHEN $7::boolean THEN NULL ELSE acknowledged_at END,
                    acknowledged_by = CASE WHEN $7::boolean THEN NULL ELSE acknowledged_by END,
                    ack_note = CASE WHEN $7::boolean THEN NULL ELSE ack_note END,
                    revision = revision + $8::int,
                    -- the alarm's text follows the pick-up (a partial read or a data-gap record is renamed while open)
                    detail = CASE WHEN $9::text IS NULL THEN detail
                                  ELSE detail || jsonb_build_object('ruleName', $9::text) END
              WHERE id = $1 AND state = 'active'`,
            [
              existing.id,
              i.value,
              i.at,
              i.priority,
              i.setpoint,
              i.ruleRevision,
              i.rearm === true,
              bump ? 1 : 0,
              typeof i.detail?.['ruleName'] === 'string' ? i.detail['ruleName'] : null,
            ],
          );
          if (i.rearm === true && existing.acknowledgedAt !== null) {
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
      try {
        await this.db.transaction(async (tx) => {
          await tx.execute(
            `INSERT INTO alarm (id, site_id, rule_id, rule_revision, kind, level, category, device_id, tag_key,
                                priority, state, started_at, last_pickup_at, peak_value, last_value, threshold,
                                unit, direction, detail, extreme_value, extreme_at, extreme_phase, revision)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active', $11, $11, $12, $13, $14, $15, $16,
                     $17::jsonb, $12, $18, $19, 1)`,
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
              extreme,
              i.value,
              i.setpoint,
              i.unit ?? '',
              i.direction,
              JSON.stringify(i.detail ?? {}),
              extreme === null ? null : i.at,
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
        // lost a race against another pick-up of the same key: take the existing-row path.
        // Or the id is a stored row's (a replay over rows stored already): a row of the same minute is this alarm
        // and is left as it is, any other one stays too and this alarm gets an id of its own
        const taken = await this.get(id);
        if (!taken) continue;
        const minute = (d: Date) => Math.floor(d.getTime() / 60_000);
        if (minute(taken.startedAt) === minute(i.at)) return { kind: 'existing', alarm: taken };
        id = randomUUID();
      }
    }
    throw new DuplicateError('alarm pick-up kept racing');
  }

  async storeCleared(i: AlarmPickupInput, clearedAt: Date, clearReason?: string): Promise<void> {
    const extreme = i.extremeValue === undefined ? i.value : i.extremeValue;
    const detail = { ...i.detail, ...(clearReason ? { clearReason } : {}) };
    await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `INSERT INTO alarm (id, site_id, rule_id, rule_revision, kind, level, category, device_id, tag_key,
                            priority, state, started_at, last_pickup_at, cleared_at, peak_value, last_value,
                            threshold, unit, direction, detail, extreme_value, extreme_at, extreme_phase, revision)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'cleared', $11, $11, $12, $13, $14, $15, $16, $17,
                 $18::jsonb, $13, $19, $20, 1)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [
          i.id,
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
          clearedAt,
          extreme,
          i.value,
          i.setpoint,
          i.unit ?? '',
          i.direction,
          JSON.stringify(detail),
          extreme === null ? null : (i.extremeAt ?? i.at),
          i.extremePhase ?? null,
        ],
      );
      if (!rows[0]) return;
      for (const [kind, at] of [
        ['pickup', i.at],
        ['dropout', clearedAt],
      ] as const)
        await insertTransition(tx, {
          alarmId: rows[0].id,
          siteId: i.siteId,
          kind,
          value: i.value,
          at,
        });
    });
  }

  async moveSince(
    oldId: string,
    newId: string,
    since: Date,
    oldPeak: AlarmPeak | null,
  ): Promise<void> {
    type Row = {
      id: string;
      site_id: string;
      direction: string;
      acknowledged_at: Date | null;
      acknowledged_by: string | null;
      ack_note: string | null;
      extreme_value: number | null;
      extreme_at: Date | null;
      extreme_phase: string | null;
    };
    await this.db.transaction(async (tx) => {
      const rows = await tx.query<Row>(
        `SELECT id, site_id, direction, acknowledged_at, acknowledged_by, ack_note, extreme_value, extreme_at,
                extreme_phase
           FROM alarm WHERE id = $1 OR id = $2 FOR UPDATE`,
        [oldId, newId],
      );
      const old = rows.find((r) => r.id === oldId);
      const now = rows.find((r) => r.id === newId);
      if (!old || !now) return;
      // the system's own "superseded" mark is not an operator's acknowledgement
      if (old.acknowledged_at && old.acknowledged_at >= since && old.acknowledged_by !== 'system') {
        await tx.execute(
          `UPDATE alarm SET acknowledged_at = $2, acknowledged_by = $3, ack_note = $4, revision = revision + 1
            WHERE id = $1 AND acknowledged_at IS NULL`,
          [newId, old.acknowledged_at, old.acknowledged_by, old.ack_note],
        );
        await tx.execute(
          `UPDATE alarm_transition SET alarm_id = $2 WHERE alarm_id = $1 AND kind = 'ack' AND time >= $3`,
          [oldId, newId, since],
        );
        const note = 'superseded by a new pick-up';
        await tx.execute(
          `UPDATE alarm SET acknowledged_at = $2, acknowledged_by = 'system', ack_note = $3,
                            revision = revision + 1
            WHERE id = $1`,
          [oldId, since, note],
        );
        await insertTransition(tx, {
          alarmId: oldId,
          siteId: old.site_id,
          kind: 'ack',
          actorName: 'system',
          note,
          at: since,
        });
      }
      if (old.extreme_at && old.extreme_at >= since && old.extreme_value !== null) {
        const worse =
          now.extreme_value === null ||
          (old.direction === 'low'
            ? old.extreme_value < now.extreme_value
            : old.extreme_value > now.extreme_value);
        const set = `UPDATE alarm SET extreme_value = $2, peak_value = $2, extreme_at = $3, extreme_phase = $4,
                                      revision = revision + 1 WHERE id = $1`;
        if (worse)
          await tx.execute(set, [newId, old.extreme_value, old.extreme_at, old.extreme_phase]);
      }
      if (oldPeak)
        await tx.execute(
          `UPDATE alarm SET extreme_value = $2, peak_value = $2, extreme_at = $3, extreme_phase = $4,
                            revision = revision + 1 WHERE id = $1`,
          [oldId, oldPeak.value, oldPeak.at, oldPeak.phase],
        );
    });
  }

  async dropout(
    id: string,
    at: Date,
    lastValue: number | null,
    clearReason?: string,
  ): Promise<AlarmInstanceRecord | null> {
    const ok = await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE alarm SET state = 'cleared', cleared_at = $2, last_value = COALESCE($3, last_value),
                detail = CASE WHEN $4::text IS NULL THEN detail
                              ELSE detail || jsonb_build_object('clearReason', $4::text) END,
                revision = revision + 1
          WHERE id = $1 AND state = 'active' RETURNING site_id`,
        [id, at, lastValue, clearReason ?? null],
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
    await this.db.execute(`UPDATE alarm SET last_value = $2 WHERE id = $1 AND state = 'active'`, [
      id,
      lastValue,
    ]);
  }

  async recordExtreme(
    id: string,
    e: { value: number; phase: AlarmExtremePhaseDb | null; at: Date },
    opts?: { transition?: boolean },
  ): Promise<AlarmInstanceRecord | null> {
    const ok = await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE alarm SET extreme_value = $2, peak_value = $2, extreme_at = $3, extreme_phase = $4
          WHERE id = $1 AND state = 'active' RETURNING site_id`,
        [id, e.value, e.at, e.phase],
      );
      if (!rows[0]) return false;
      if (opts?.transition !== false && !(await hasTransition(tx, id, 'extreme', e.at))) {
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
        `UPDATE alarm SET acknowledged_at = $2, acknowledged_by = $3, ack_note = $4, revision = revision + 1
          WHERE id = $1 AND acknowledged_at IS NULL AND ($5::int IS NULL OR revision = $5::int)
          RETURNING site_id`,
        [id, actor.at, actor.by, actor.note, expectedRevision],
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
    await this.db.transaction(async (tx) => {
      // a repeat of a write whose answer was lost: the row and its history line are there already
      if (await hasTransition(tx, id, 'shelve', s.at)) return;
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE alarm SET shelved_until = $2, shelved_by = $3, shelve_note = $4, revision = revision + 1
          WHERE id = $1 RETURNING site_id`,
        [id, s.until, s.by, s.note],
      );
      if (!rows[0]) return;
      await insertTransition(tx, {
        alarmId: id,
        siteId: rows[0].site_id,
        kind: 'shelve',
        actorId: s.actorId,
        actorName: s.by,
        note: s.note,
        at: s.at,
      });
    });
    return this.get(id);
  }

  async unshelve(
    id: string,
    at: Date,
    actor?: { by: string | null; actorId: string | null },
  ): Promise<AlarmInstanceRecord | null> {
    await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ site_id: string }>(
        `UPDATE alarm SET shelved_until = NULL, shelved_by = NULL, shelve_note = NULL, revision = revision + 1
          WHERE id = $1 AND shelved_until IS NOT NULL RETURNING site_id`,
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
        `UPDATE alarm SET suppressed = $2, revision = revision + 1
          WHERE id = $1 AND suppressed <> $2::boolean RETURNING site_id`,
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
    await this.db.execute(`UPDATE alarm SET chattering = $2 WHERE id = $1`, [id, chattering]);
  }

  async setDetail(id: string, patch: Record<string, unknown>): Promise<void> {
    await this.db.execute(`UPDATE alarm SET detail = detail || $2::jsonb WHERE id = $1`, [
      id,
      JSON.stringify(patch),
    ]);
  }

  async occurrences(id: string): Promise<number> {
    const rows = await this.db.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM alarm b JOIN alarm a ON a.id = $1
        WHERE b.device_id = a.device_id AND b.level = a.level
          AND (b.rule_id = a.rule_id OR (b.rule_id IS NULL AND a.rule_id IS NULL))`,
      [id],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async pickupCounts(ids: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (ids.length === 0) return out;
    const rows = await this.db.query<{ id: string; n: string }>(
      `SELECT a.id::text AS id, COUNT(t.id) AS n FROM alarm a
         LEFT JOIN alarm_transition t ON t.alarm_id = a.id AND t.kind = 'pickup'
        WHERE a.id = ANY($1::uuid[]) GROUP BY a.id`,
      [[...ids]],
    );
    for (const r of rows) out.set(r.id, Math.max(1, Number(r.n)));
    return out;
  }

  async occurrenceCounts(
    siteId: string,
    opts: { deviceIds?: readonly string[] } = {},
  ): Promise<Map<string, number>> {
    const byDevice = opts.deviceIds !== undefined;
    const rows = await this.db.query<{
      rule_id: string | null;
      device_id: string;
      level: string;
      n: string;
    }>(
      `SELECT rule_id::text AS rule_id, device_id, level, COUNT(*) AS n FROM alarm
        WHERE site_id = $1${byDevice ? ' AND device_id = ANY($2::text[])' : ''}
        GROUP BY rule_id, device_id, level`,
      byDevice ? [siteId, [...(opts.deviceIds ?? [])]] : [siteId],
    );
    return new Map(rows.map((r) => [`${r.rule_id ?? ''}|${r.device_id}|${r.level}`, Number(r.n)]));
  }

  async listActive(siteId: string): Promise<AlarmInstanceRecord[]> {
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_SELECT_COLS} FROM alarm a WHERE a.site_id = $1 AND a.state = 'active'
        ORDER BY ${PICKUP_TS} DESC, a.id DESC`,
      [siteId],
    );
    return rows.map(toAlarmInstance);
  }

  async list(siteId: string, f: AlarmListFilter): Promise<AlarmListPage> {
    const limit = clampLimit(f.limit);
    const { where, params, joinRule } = buildAlarmWhere(PG, siteId, f, f.now ?? new Date());
    params.push(limit + 1);
    const rows = await this.db.query<AlarmRow>(
      `SELECT ${ALARM_SELECT_COLS} FROM alarm a
         ${joinRule ? 'LEFT JOIN alarm_rule r ON r.id = a.rule_id' : ''}
        WHERE ${where.join(' AND ')}
        ORDER BY ${alarmOrderBy(f)}
        LIMIT $${params.length}`,
      params,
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
    const rows = await this.db.query<Record<string, unknown>>(countsSql(PG), [siteId, now]);
    return toCounts(rows[0]);
  }

  async appendTransition(t: NewTransitionInput): Promise<AlarmTransitionRecord> {
    const rows = await this.db.query<TransitionRow>(
      `INSERT INTO alarm_transition (alarm_id, site_id, time, kind, value, actor_id, actor_name, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${TRANSITION_COLS}`,
      [
        t.alarmId,
        t.siteId,
        t.at,
        t.kind,
        t.value ?? null,
        t.actorId ?? null,
        t.actorName ?? null,
        t.note ?? null,
      ],
    );
    return toTransitionRecord(rows[0] as TransitionRow);
  }

  async history(q: TransitionQuery): Promise<AlarmTransitionPageRecord> {
    const limit = clampLimit(q.limit);
    const params: unknown[] = [];
    const add = (v: unknown): string => {
      params.push(v);
      return `$${params.length}`;
    };
    const where = [`site_id = ${add(q.siteId)}`];
    if (q.alarmId) where.push(`alarm_id = ${add(q.alarmId)}`);
    if (q.kinds?.length)
      where.push(`kind = ANY(${add([...q.kinds] as AlarmTransitionKind[])}::text[])`);
    if (q.from) where.push(`time >= ${add(q.from)}`);
    if (q.to) where.push(`time < ${add(q.to)}`);
    if (q.after) {
      const t = add(q.after.time);
      where.push(`(time < ${t} OR (time = ${t} AND id < ${add(q.after.id)}::bigint))`);
    }
    const lim = add(limit + 1);
    const rows = await this.db.query<TransitionRow>(
      `SELECT ${TRANSITION_COLS} FROM alarm_transition
        WHERE ${where.join(' AND ')}
        ORDER BY time DESC, alarm_transition.id DESC LIMIT ${lim}`, // a bare `id` is the text column
      params,
    );
    const items = rows.slice(0, limit).map(toTransitionRecord);
    const last = items[items.length - 1];
    return { items, next: rows.length > limit && last ? { time: last.time, id: last.id } : null };
  }
}

// ------------------------------------------------------------------------------------------- incidents

async function recomputeIncident(tx: AppTx, incidentId: string): Promise<void> {
  const agg = await tx.query<{ n: string; d: string; m: number | null }>(
    `SELECT COUNT(*) AS n, COUNT(DISTINCT device_id) AS d, MAX(${PRIORITY_RANK_CASE}) AS m
       FROM alarm WHERE incident_id = $1`,
    [incidentId],
  );
  const a = agg[0];
  await tx.execute(
    `UPDATE incident SET alarm_count = $2, device_count = $3, max_priority = $4 WHERE id = $1`,
    [incidentId, Number(a?.n ?? 0), Number(a?.d ?? 0), priorityFromRank(a?.m ?? null)],
  );
}

export class PgIncidentRepository implements IncidentRepository {
  constructor(private readonly db: AppDbService) {}

  private async getRecord(id: string): Promise<IncidentRecord | null> {
    const rows = await this.db.query<IncidentRow>(
      `SELECT ${PG_INCIDENT_COLS} FROM incident WHERE id = $1`,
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
      `INSERT INTO incident (id, site_id, signature, category, title, started_at, max_priority, alarm_count, device_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0)
       ON CONFLICT (id) DO NOTHING`, // a retry after a timeout finds the row it already wrote
      [id, i.siteId, i.signature, i.category, i.title, i.startedAt, i.maxPriority],
    );
    return (await this.getRecord(id)) as IncidentRecord;
  }

  async attach(
    incidentId: string,
    alarmId: string,
    title?: string,
  ): Promise<IncidentRecord | null> {
    const ok = await this.db.transaction(async (tx) => {
      const inc = await tx.query<{ id: string }>(`SELECT id FROM incident WHERE id = $1`, [
        incidentId,
      ]);
      const prev = await tx.query<{ incident_id: string | null }>(
        `SELECT incident_id FROM alarm WHERE id = $1`,
        [alarmId],
      );
      if (!inc[0] || !prev[0]) return false;
      await tx.execute(`UPDATE alarm SET incident_id = $2 WHERE id = $1`, [alarmId, incidentId]);
      await recomputeIncident(tx, incidentId);
      const old = prev[0].incident_id;
      if (old && old !== incidentId) await recomputeIncident(tx, old);
      if (title !== undefined)
        await tx.execute(`UPDATE incident SET title = $2 WHERE id = $1`, [incidentId, title]);
      return true;
    });
    return ok ? this.getRecord(incidentId) : null;
  }

  async close(id: string, endedAt: Date, approximate = false): Promise<IncidentRecord | null> {
    await this.db.execute(
      `UPDATE incident SET ended_at = $2, end_approximate = $3 WHERE id = $1 AND ended_at IS NULL`,
      [id, endedAt, approximate],
    );
    return this.getRecord(id);
  }

  async correctEnd(id: string, endedAt: Date): Promise<void> {
    await this.db.execute(
      `UPDATE incident SET ended_at = $2, end_approximate = false WHERE id = $1 AND end_approximate`,
      [id, endedAt],
    );
  }

  async approximateEnds(siteId: string, since: Date): Promise<IncidentRecord[]> {
    const rows = await this.db.query<IncidentRow>(
      `SELECT ${PG_INCIDENT_COLS} FROM incident
        WHERE site_id = $1 AND end_approximate AND ended_at >= $2 ORDER BY started_at, id`,
      [siteId, since],
    );
    return rows.map(toIncidentRecord);
  }

  async find(id: string): Promise<IncidentRecord | null> {
    return this.getRecord(id);
  }

  async get(id: string): Promise<IncidentDetailRecord | null> {
    const rec = await this.getRecord(id);
    if (!rec) return null;
    const ids = await this.db.query<{ id: string }>(
      `SELECT id FROM alarm WHERE incident_id = $1 ORDER BY started_at, id`,
      [id],
    );
    return { ...rec, alarmIds: ids.map((r) => r.id) };
  }

  async listOpen(siteId: string): Promise<IncidentRecord[]> {
    const rows = await this.db.query<IncidentRow>(
      `SELECT ${PG_INCIDENT_COLS} FROM incident WHERE site_id = $1 AND ended_at IS NULL
        ORDER BY started_at DESC, id DESC`,
      [siteId],
    );
    return rows.map(toIncidentRecord);
  }

  async list(siteId: string, f: IncidentListFilter): Promise<IncidentPage> {
    const limit = clampLimit(f.limit);
    const params: unknown[] = [];
    const add = (v: unknown): string => {
      params.push(v);
      return `$${params.length}`;
    };
    const where = [`site_id = ${add(siteId)}`];
    if (f.open === true) where.push('ended_at IS NULL');
    if (f.open === false) where.push('ended_at IS NOT NULL');
    if (f.from) where.push(`started_at >= ${add(f.from)}`);
    if (f.to) where.push(`started_at < ${add(f.to)}`);
    if (f.after) {
      const t = add(f.after.startedAt);
      where.push(`(started_at < ${t} OR (started_at = ${t} AND id < ${add(f.after.id)}::uuid))`);
    }
    const lim = add(limit + 1);
    const rows = await this.db.query<IncidentRow>(
      `SELECT ${PG_INCIDENT_COLS} FROM incident WHERE ${where.join(' AND ')}
        ORDER BY started_at DESC, id DESC LIMIT ${lim}`,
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

/** The alarm v2 repositories on one write pool; the module exposes each under its abstract token. */
export class PgAlarmRepositories {
  readonly rules: AlarmRuleRepository;
  readonly instances: AlarmInstanceRepository;
  readonly incidents: IncidentRepository;

  constructor(db: AppDbService) {
    this.rules = new PgAlarmRuleRepository(db);
    this.instances = new PgAlarmInstanceRepository(db);
    this.incidents = new PgIncidentRepository(db);
  }
}
