-- 0009_alarms_v2.down.sql : reverse of 0009_alarms_v2.up.sql. Drops only what that migration added and restores
-- the W5 constraints and indexes. Documented data loss: transitions, incidents, system settings, alarms and rules
-- of the new kinds or of priority info, soft-deleted rules, doc-based rule detail and every new alarm column.
-- Rows that would violate the restored W5 uniqueness are removed (rules) or closed (alarms) first.

DROP INDEX IF EXISTS app.audit_event_actor_time_idx;
DROP INDEX IF EXISTS app.audit_event_action_time_idx;

DROP TABLE IF EXISTS app.system_setting;
DROP TABLE IF EXISTS app.incident;
DROP TABLE IF EXISTS app.alarm_transition;

-- alarm: make the data fit the W5 model, then restore it
DELETE FROM app.alarm
 WHERE kind NOT IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss') OR priority = 'info';
UPDATE app.alarm SET state = 'cleared', cleared_at = now()
 WHERE state = 'active' AND id IN (
   SELECT id FROM (
     SELECT id, ROW_NUMBER() OVER (PARTITION BY site_id, kind, device_id ORDER BY started_at DESC, id DESC) AS rn
       FROM app.alarm WHERE state = 'active') t
   WHERE rn > 1);

DROP INDEX IF EXISTS app.alarm_pickup_idx;
DROP INDEX IF EXISTS app.alarm_site_state_ack_idx;
DROP INDEX IF EXISTS app.alarm_active_key;
CREATE UNIQUE INDEX alarm_active_key ON app.alarm (site_id, kind, device_id) WHERE state = 'active';

ALTER TABLE app.alarm
  DROP CONSTRAINT alarm_revision_check,
  DROP CONSTRAINT alarm_extreme_phase_check,
  DROP CONSTRAINT alarm_category_check,
  DROP CONSTRAINT alarm_level_check,
  DROP CONSTRAINT alarm_priority_check,
  DROP CONSTRAINT alarm_kind_check;
ALTER TABLE app.alarm
  DROP COLUMN revision, DROP COLUMN chattering, DROP COLUMN incident_id, DROP COLUMN suppressed,
  DROP COLUMN shelve_note, DROP COLUMN shelved_by, DROP COLUMN shelved_until, DROP COLUMN last_pickup_at,
  DROP COLUMN extreme_phase, DROP COLUMN extreme_at, DROP COLUMN extreme_value,
  DROP COLUMN rule_revision, DROP COLUMN category, DROP COLUMN level;
ALTER TABLE app.alarm ADD CONSTRAINT alarm_kind_check
  CHECK (kind IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss'));
ALTER TABLE app.alarm ADD CONSTRAINT alarm_priority_check CHECK (priority IN ('high', 'medium', 'low'));

-- alarm_rule
DELETE FROM app.alarm_rule
 WHERE deleted_at IS NOT NULL OR priority = 'info'
    OR kind NOT IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss');
DELETE FROM app.alarm_rule WHERE id IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY site_id, kind, scope_node_id ORDER BY updated_at DESC, id DESC) AS rn
      FROM app.alarm_rule) t
  WHERE rn > 1);

DROP INDEX IF EXISTS app.alarm_rule_site_enabled_idx;
DROP INDEX IF EXISTS app.alarm_rule_legacy_scope_key;
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_scope_key UNIQUE (site_id, kind, scope_node_id);

ALTER TABLE app.alarm_rule
  DROP CONSTRAINT alarm_rule_revision_check,
  DROP CONSTRAINT alarm_rule_doc_check,
  DROP CONSTRAINT alarm_rule_category_check,
  DROP CONSTRAINT alarm_rule_priority_check,
  DROP CONSTRAINT alarm_rule_kind_check;
ALTER TABLE app.alarm_rule
  DROP COLUMN deleted_at, DROP COLUMN created_at, DROP COLUMN created_by, DROP COLUMN revision,
  DROP COLUMN is_system_override, DROP COLUMN doc, DROP COLUMN category, DROP COLUMN name;
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_kind_check
  CHECK (kind IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss'));
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_priority_check CHECK (priority IN ('high', 'medium', 'low'));
