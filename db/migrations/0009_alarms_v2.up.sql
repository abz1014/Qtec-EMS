-- 0009_alarms_v2.up.sql : extends the W5 alarm tables for Phase B (plan rev 3 AD-B13, B1.2) and adds
-- alarm_transition, incident and system_setting plus two audit_event indexes. Additive: no existing column
-- is dropped or retyped, W5 rows stay valid (no data migration of JSON; SQL never reads inside JSON).
-- Also adds the alarm extremes needed by the ITIC and alarm-window trend views (X0.3):
-- extreme_value (backfilled from peak_value) and extreme_phase (L1/L2/L3, NULL when not phase specific).
-- App schema only, no Timescale objects, so no `-- ems:pause-jobs` marker. Mirror: MSSQL 0010_alarms_v2.

-- ---------------------------------------------------------------- alarm_rule
ALTER TABLE app.alarm_rule
  ADD COLUMN name               text        NOT NULL DEFAULT '',
  ADD COLUMN category           text        NOT NULL DEFAULT 'general',
  ADD COLUMN doc                jsonb,                          -- NULL for W5 rows; the API synthesises it from params
  ADD COLUMN is_system_override boolean     NOT NULL DEFAULT false,
  ADD COLUMN revision           integer     NOT NULL DEFAULT 1,
  ADD COLUMN created_by         text,
  ADD COLUMN created_at         timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN deleted_at         timestamptz;

UPDATE app.alarm_rule SET category = CASE kind
    WHEN 'voltage_ln' THEN 'power_quality' WHEN 'frequency' THEN 'power_quality'
    WHEN 'power_factor' THEN 'power_quality' WHEN 'demand_mdi' THEN 'energy'
    WHEN 'comm_loss' THEN 'system_health' ELSE 'general' END;
UPDATE app.alarm_rule SET created_at = updated_at;

ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_kind_check;
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_kind_check CHECK (kind IN (
  'voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss',
  'threshold', 'rate_of_change', 'stale', 'data_health', 'counter_reset', 'system', 'pf_min', 'derived_threshold'));
ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_priority_check;
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_priority_check CHECK (priority IN ('high', 'medium', 'low', 'info'));
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_category_check CHECK (category IN (
  'power_quality', 'energy', 'asset', 'diagnostics', 'system_health', 'general'));
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_doc_check CHECK (doc IS NULL OR jsonb_typeof(doc) = 'object');
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_revision_check CHECK (revision >= 1);

-- Several rules of one kind may now exist per site and scope; only legacy (doc-less) rules keep the W5 uniqueness.
ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_scope_key;
CREATE UNIQUE INDEX alarm_rule_legacy_scope_key ON app.alarm_rule (site_id, kind, scope_node_id)
  WHERE doc IS NULL AND deleted_at IS NULL;
CREATE INDEX alarm_rule_site_enabled_idx ON app.alarm_rule (site_id, enabled);

-- --------------------------------------------------------------------- alarm
ALTER TABLE app.alarm
  ADD COLUMN level           text             NOT NULL DEFAULT '',
  ADD COLUMN category        text             NOT NULL DEFAULT 'general',
  ADD COLUMN rule_revision   integer          NOT NULL DEFAULT 0,
  ADD COLUMN extreme_value   double precision,                  -- worst value while active (ITIC magnitude)
  ADD COLUMN extreme_at      timestamptz,
  ADD COLUMN extreme_phase   text,                              -- L1, L2 or L3; NULL when not phase specific
  ADD COLUMN last_pickup_at  timestamptz,
  ADD COLUMN shelved_until   timestamptz,
  ADD COLUMN shelved_by      text,
  ADD COLUMN shelve_note     text,
  ADD COLUMN suppressed      boolean          NOT NULL DEFAULT false,
  ADD COLUMN incident_id     uuid,                              -- no FK: incidents can be purged on their own
  ADD COLUMN chattering      boolean          NOT NULL DEFAULT false,
  ADD COLUMN revision        integer          NOT NULL DEFAULT 1;

UPDATE app.alarm SET
  category = CASE kind
    WHEN 'voltage_ln' THEN 'power_quality' WHEN 'frequency' THEN 'power_quality'
    WHEN 'power_factor' THEN 'power_quality' WHEN 'demand_mdi' THEN 'energy'
    WHEN 'comm_loss' THEN 'system_health' ELSE 'general' END,
  extreme_value = peak_value,
  last_pickup_at = started_at;

ALTER TABLE app.alarm DROP CONSTRAINT alarm_kind_check;
ALTER TABLE app.alarm ADD CONSTRAINT alarm_kind_check CHECK (kind IN (
  'voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss',
  'threshold', 'rate_of_change', 'stale', 'data_health', 'counter_reset', 'system', 'pf_min', 'derived_threshold'));
ALTER TABLE app.alarm DROP CONSTRAINT alarm_priority_check;
ALTER TABLE app.alarm ADD CONSTRAINT alarm_priority_check CHECK (priority IN ('high', 'medium', 'low', 'info'));
ALTER TABLE app.alarm ADD CONSTRAINT alarm_level_check CHECK (level IN ('', 'hihi', 'hi', 'lo', 'lolo'));
ALTER TABLE app.alarm ADD CONSTRAINT alarm_category_check CHECK (category IN (
  'power_quality', 'energy', 'asset', 'diagnostics', 'system_health', 'general'));
ALTER TABLE app.alarm ADD CONSTRAINT alarm_extreme_phase_check CHECK (extreme_phase IS NULL OR extreme_phase IN ('L1', 'L2', 'L3'));
ALTER TABLE app.alarm ADD CONSTRAINT alarm_revision_check CHECK (revision >= 1);

-- One active alarm per rule, meter and level (a site can have several rules of one kind). NULLS NOT DISTINCT
-- matches SQL Server, where a NULL rule_id (deleted rule) counts as equal.
DROP INDEX app.alarm_active_key;
CREATE UNIQUE INDEX alarm_active_key ON app.alarm (rule_id, device_id, level) NULLS NOT DISTINCT
  WHERE state = 'active';
CREATE INDEX alarm_site_state_ack_idx ON app.alarm (site_id, state, acknowledged_at, priority);
CREATE INDEX alarm_pickup_idx ON app.alarm (last_pickup_at DESC);

-- ----------------------------------------------------------- alarm_transition
CREATE TABLE app.alarm_transition (
  id          bigserial PRIMARY KEY,
  alarm_id    uuid             NOT NULL REFERENCES app.alarm(id) ON DELETE CASCADE,
  site_id     text             NOT NULL REFERENCES site(id),
  time        timestamptz      NOT NULL DEFAULT now(),
  kind        text             NOT NULL,
  value       double precision,
  actor_id    uuid,                                   -- no FK: rows must outlive the user; actor_name keeps who it was
  actor_name  text,
  note        text,
  CONSTRAINT alarm_transition_kind_check CHECK (kind IN
    ('pickup', 'dropout', 'ack', 'shelve', 'unshelve', 'extreme', 'suppress', 'unsuppress')),
  CONSTRAINT alarm_transition_note_check CHECK (note IS NULL OR char_length(note) <= 500)
);
CREATE INDEX alarm_transition_time_idx ON app.alarm_transition (time DESC);
CREATE INDEX alarm_transition_alarm_idx ON app.alarm_transition (alarm_id, time DESC);
CREATE INDEX alarm_transition_site_idx ON app.alarm_transition (site_id, time DESC);

-- ------------------------------------------------------------------ incident
CREATE TABLE app.incident (
  id            uuid PRIMARY KEY,
  site_id       text        NOT NULL REFERENCES site(id),
  signature     text        NOT NULL,
  category      text        NOT NULL DEFAULT 'general',
  title         text        NOT NULL,
  started_at    timestamptz NOT NULL,
  ended_at      timestamptz,
  max_priority  text        NOT NULL,
  alarm_count   integer     NOT NULL DEFAULT 0,
  device_count  integer     NOT NULL DEFAULT 0,
  CONSTRAINT incident_category_check CHECK (category IN (
    'power_quality', 'energy', 'asset', 'diagnostics', 'system_health', 'general')),
  CONSTRAINT incident_priority_check CHECK (max_priority IN ('high', 'medium', 'low', 'info')),
  CONSTRAINT incident_counts_check CHECK (alarm_count >= 0 AND device_count >= 0)
);
CREATE INDEX incident_site_started_idx ON app.incident (site_id, started_at DESC);
CREATE INDEX incident_ended_idx ON app.incident (ended_at);

-- ------------------------------------------------------------ system_setting
CREATE TABLE app.system_setting (
  key         text PRIMARY KEY,
  value       jsonb       NOT NULL,                  -- object or array, e.g. {"v": 730}: ISJSON rejects bare scalars
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT system_setting_value_check CHECK (jsonb_typeof(value) IN ('object', 'array'))
);

-- ---------------------------------------------------------------- audit_event
CREATE INDEX audit_event_action_time_idx ON app.audit_event (action, time DESC);
CREATE INDEX audit_event_actor_time_idx ON app.audit_event (actor_name, time DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON app.alarm_transition, app.incident, app.system_setting TO ems_app_rw;
GRANT USAGE, SELECT ON SEQUENCE app.alarm_transition_id_seq TO ems_app_rw;
