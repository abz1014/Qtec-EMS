-- 0010_alarms_v2.down.sql : reverse of 0010_alarms_v2.up.sql. Drops only what that migration added and restores
-- the W5 constraints and indexes. Documented data loss: transitions, incidents, system settings, alarms and rules
-- of the new kinds or of priority info, soft-deleted rules, doc-based rule detail and every new alarm column.
-- Rows that would violate the restored W5 uniqueness are removed (rules) or closed (alarms) first.

DROP INDEX IF EXISTS audit_event_actor_time_idx ON app.audit_event;
DROP INDEX IF EXISTS audit_event_action_time_idx ON app.audit_event;
DROP TABLE IF EXISTS app.system_setting;
DROP TABLE IF EXISTS app.incident;
DROP TABLE IF EXISTS app.alarm_transition;
DROP SEQUENCE IF EXISTS app.alarm_transition_id_seq;
GO

-- alarm: make the data fit the W5 model, then restore it
DELETE FROM app.alarm
 WHERE kind NOT IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss') OR priority = 'info';
GO
WITH d AS (
  SELECT state, cleared_at,
         ROW_NUMBER() OVER (PARTITION BY site_id, kind, device_id ORDER BY started_at DESC, id DESC) AS rn
    FROM app.alarm WHERE state = 'active')
UPDATE d SET state = 'cleared', cleared_at = SYSUTCDATETIME() WHERE rn > 1;
GO

DROP INDEX alarm_pickup_idx ON app.alarm;
DROP INDEX alarm_site_state_ack_idx ON app.alarm;
DROP INDEX alarm_active_key ON app.alarm;
GO
CREATE UNIQUE INDEX alarm_active_key ON app.alarm (site_id, kind, device_id) WHERE state = 'active';
GO

ALTER TABLE app.alarm DROP CONSTRAINT alarm_incident_id_check;
ALTER TABLE app.alarm DROP CONSTRAINT alarm_revision_check;
ALTER TABLE app.alarm DROP CONSTRAINT alarm_extreme_phase_check;
ALTER TABLE app.alarm DROP CONSTRAINT alarm_category_check;
ALTER TABLE app.alarm DROP CONSTRAINT alarm_level_check;
ALTER TABLE app.alarm DROP CONSTRAINT alarm_priority_check;
ALTER TABLE app.alarm DROP CONSTRAINT alarm_kind_check;
ALTER TABLE app.alarm DROP CONSTRAINT df_alarm_level, df_alarm_category, df_alarm_rule_revision,
  df_alarm_suppressed, df_alarm_chattering, df_alarm_revision;
ALTER TABLE app.alarm DROP COLUMN revision, chattering, incident_id, suppressed, shelve_note, shelved_by,
  shelved_until, last_pickup_at, extreme_phase, extreme_at, extreme_value, rule_revision, category, level;
GO
ALTER TABLE app.alarm ADD CONSTRAINT alarm_kind_check
  CHECK (kind IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss'));
ALTER TABLE app.alarm ADD CONSTRAINT alarm_priority_check CHECK (priority IN ('high', 'medium', 'low'));
GO

-- alarm_rule
DELETE FROM app.alarm_rule
 WHERE deleted_at IS NOT NULL OR priority = 'info'
    OR kind NOT IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss');
GO
WITH d AS (
  SELECT ROW_NUMBER() OVER (PARTITION BY site_id, kind, scope_node_id ORDER BY updated_at DESC, id DESC) AS rn
    FROM app.alarm_rule)
DELETE FROM d WHERE rn > 1;
GO

DROP INDEX alarm_rule_site_enabled_idx ON app.alarm_rule;
DROP INDEX alarm_rule_legacy_scope_key ON app.alarm_rule;
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_scope_key UNIQUE (site_id, kind, scope_node_id);
GO

ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_revision_check;
ALTER TABLE app.alarm_rule DROP CONSTRAINT ck_alarm_rule_doc_json;
ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_category_check;
ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_priority_check;
ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_kind_check;
ALTER TABLE app.alarm_rule DROP CONSTRAINT df_alarm_rule_name, df_alarm_rule_category, df_alarm_rule_sysov,
  df_alarm_rule_revision, df_alarm_rule_created;
ALTER TABLE app.alarm_rule DROP COLUMN deleted_at, created_at, created_by, revision, is_system_override, doc,
  category, name;
GO
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_kind_check
  CHECK (kind IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss'));
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_priority_check CHECK (priority IN ('high', 'medium', 'low'));
GO
