-- 0013_w5_demand_backup.down.sql : reverse of 0013_w5_demand_backup.up.sql.
-- Restores every rule the converter touched from the backup, column for column (name, enabled, priority, delays,
-- params, revision, updated_at, doc NULL, deleted_at), brings merged W5 rows back to life and puts the merge targets'
-- doc, enabled, revision and updated_at back. Then drops the backup table (the only object the up created).
-- Documented losses: document-only fields after the conversion (`--revert` first keeps a changed warnPct); alarms
-- of a merged rule closed with "rule removed" stay closed. No pre-existing row is deleted.

UPDATE r
   SET name = b.name, kind = b.kind, category = b.category, enabled = b.enabled, priority = b.priority,
       scope_node_id = b.scope_node_id, params = b.params, raise_delay_s = b.raise_delay_s,
       clear_delay_s = b.clear_delay_s, doc = b.doc, is_system_override = b.is_system_override,
       revision = b.revision, created_by = b.created_by, created_at = b.created_at,
       updated_at = b.updated_at, deleted_at = b.deleted_at
  FROM app.alarm_rule AS r
  JOIN app.alarm_rule_w5_backup AS b ON r.id = b.id
 WHERE b.action IS NOT NULL;
GO

UPDATE r
   SET doc = b.target_doc_before, enabled = b.target_enabled_before,
       revision = b.target_revision_before, updated_at = b.target_updated_at_before
  FROM app.alarm_rule AS r
  JOIN app.alarm_rule_w5_backup AS b ON r.id = b.merged_into
 WHERE b.action = 'merged' AND b.target_revision_before IS NOT NULL;
GO

DROP TABLE IF EXISTS app.alarm_rule_w5_backup;
GO
