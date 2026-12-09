-- 0013_w5_demand_backup.up.sql : backup table for the retirement of the W5 demand rule (Wave 4, B2.6w); mirror of
-- PG 0013_w5_demand_backup. Owner decision 20: one demand rule per scope. The API's converter (`alarms
-- retire-w5-demand`, TypeScript) turns the doc-less W5 `demand_mdi` row into a rule document, or merges it into an
-- existing document demand rule. This migration only keeps a full copy of every live W5 demand row so that the down
-- migration can restore it. SQL never reads inside JSON: the columns are copied as they are (AD-B13 "no data
-- migration of W5 rows" is superseded for demand_mdi only).
--
-- Columns: every app.alarm_rule column of the W5 row, then
--   action                    NULL (not converted yet), 'converted' (the row became a document rule in place) or
--                             'merged' (the row was soft deleted and its setpoint went into an existing document rule)
--   merged_into               id of the document rule that took the setpoint
--   target_*_before           raw copies of the merge target's doc, enabled, revision and updated_at
--   converted_at              when the converter ran
-- The converter copies the W5 row again inside its own transaction just before it writes.
--
-- Down: restores every touched rule column for column and drops this table. Losses: document-only fields
-- (highPct, a pinned source, a renamed rule, a changed priority) after the conversion; `--revert` first keeps a
-- changed warnPct. A revert never reopens alarms of a merged rule that were closed with "rule removed".
-- Types per docs/db-contract.md: identifiers char/varchar BIN2, datetime2(6) UTC, JSON as nvarchar(max).

CREATE TABLE app.alarm_rule_w5_backup (
  id                        char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  site_id                   varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  name                      nvarchar(200) NOT NULL,
  kind                      varchar(32)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  category                  varchar(32)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  enabled                   bit           NOT NULL,
  priority                  varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  scope_node_id             varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  params                    nvarchar(max) NOT NULL,
  raise_delay_s             int           NOT NULL,
  clear_delay_s             int           NOT NULL,
  doc                       nvarchar(max) NULL,
  is_system_override        bit           NOT NULL,
  revision                  int           NOT NULL,
  created_by                nvarchar(200) NULL,
  created_at                datetime2(6)  NOT NULL,
  updated_at                datetime2(6)  NOT NULL,
  deleted_at                datetime2(6)  NULL,
  action                    varchar(16)   COLLATE Latin1_General_100_BIN2 NULL,
  merged_into               char(36)      COLLATE Latin1_General_100_BIN2 NULL,
  target_doc_before         nvarchar(max) NULL,
  target_enabled_before     bit           NULL,
  target_revision_before    int           NULL,
  target_updated_at_before  datetime2(6)  NULL,
  converted_at              datetime2(6)  NULL,
  CONSTRAINT pk_alarm_rule_w5_backup PRIMARY KEY CLUSTERED (id),
  CONSTRAINT alarm_rule_w5_backup_action_check CHECK (action IS NULL OR action IN ('converted', 'merged'))
);
GO

INSERT INTO app.alarm_rule_w5_backup
  (id, site_id, name, kind, category, enabled, priority, scope_node_id, params, raise_delay_s, clear_delay_s, doc,
   is_system_override, revision, created_by, created_at, updated_at, deleted_at)
SELECT id, site_id, name, kind, category, enabled, priority, scope_node_id, params, raise_delay_s, clear_delay_s, doc,
       is_system_override, revision, created_by, created_at, updated_at, deleted_at
  FROM app.alarm_rule
 WHERE kind = 'demand_mdi' AND doc IS NULL AND deleted_at IS NULL AND is_system_override = 0;
GO
-- the schema-level grant of 0008 covers the new table
