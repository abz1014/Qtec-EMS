-- 0013_w5_demand_backup.up.sql : backup table for the retirement of the W5 demand rule (Wave 4, B2.6w).
-- Owner decision 20: one demand rule per scope. The API's converter (`alarms retire-w5-demand`, TypeScript) turns the
-- doc-less W5 `demand_mdi` row into a rule document, or merges it into an existing document demand rule. This
-- migration only keeps a full copy of every live W5 demand row so that the down migration can restore it. SQL
-- never reads inside JSON: the columns are copied as they are, and the converter builds and validates the new
-- document in TypeScript (AD-B13 "no data migration of W5 rows" is superseded for demand_mdi only).
--
-- Columns: every app.alarm_rule column of the W5 row, then
--   action                    NULL (not converted yet), 'converted' (the row became a document rule in place) or
--                             'merged' (the row was soft deleted and its setpoint went into an existing document rule)
--   merged_into               id of the document rule that took the setpoint
--   target_*_before           raw copies of the merge target's doc, enabled, revision and updated_at, written by the
--                             converter just before it changes the target
--   converted_at              when the converter ran
-- The converter copies the W5 row again inside its own transaction just before it writes (an edit made between this
-- migration and the conversion is kept by the down).
--
-- Down (see 0013_w5_demand_backup.down.sql): restores every touched rule column for column and drops this table.
-- Losses of a down after conversion: fields that exist only in the document (`highPct`, a pinned `source`, a
-- renamed rule, a changed priority of the document) are not restored; `alarms retire-w5-demand --revert` first
-- copies a changed `warnPct` of a converted rule back into the backup (params.pct). A revert never reopens alarms of
-- a merged rule that were closed with the note "rule removed".
-- App schema only, no Timescale objects, so no `-- ems:pause-jobs` marker. Mirror: MSSQL 0013_w5_demand_backup.

CREATE TABLE app.alarm_rule_w5_backup (
  id                        uuid        PRIMARY KEY,
  site_id                   text        NOT NULL,
  name                      text        NOT NULL,
  kind                      text        NOT NULL,
  category                  text        NOT NULL,
  enabled                   boolean     NOT NULL,
  priority                  text        NOT NULL,
  scope_node_id             text        NOT NULL,
  params                    jsonb       NOT NULL,
  raise_delay_s             integer     NOT NULL,
  clear_delay_s             integer     NOT NULL,
  doc                       jsonb,
  is_system_override        boolean     NOT NULL,
  revision                  integer     NOT NULL,
  created_by                text,
  created_at                timestamptz NOT NULL,
  updated_at                timestamptz NOT NULL,
  deleted_at                timestamptz,
  action                    text,
  merged_into               uuid,
  target_doc_before         jsonb,
  target_enabled_before     boolean,
  target_revision_before    integer,
  target_updated_at_before  timestamptz,
  converted_at              timestamptz,
  CONSTRAINT alarm_rule_w5_backup_action_check CHECK (action IS NULL OR action IN ('converted', 'merged'))
);

INSERT INTO app.alarm_rule_w5_backup
  (id, site_id, name, kind, category, enabled, priority, scope_node_id, params, raise_delay_s, clear_delay_s, doc,
   is_system_override, revision, created_by, created_at, updated_at, deleted_at)
SELECT id, site_id, name, kind, category, enabled, priority, scope_node_id, params, raise_delay_s, clear_delay_s, doc,
       is_system_override, revision, created_by, created_at, updated_at, deleted_at
  FROM app.alarm_rule
 WHERE kind = 'demand_mdi' AND doc IS NULL AND deleted_at IS NULL AND NOT is_system_override;

GRANT SELECT, INSERT, UPDATE, DELETE ON app.alarm_rule_w5_backup TO ems_app_rw;
