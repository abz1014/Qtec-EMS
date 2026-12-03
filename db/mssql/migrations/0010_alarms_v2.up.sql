-- 0010_alarms_v2.up.sql : extends the W5 alarm tables for Phase B (plan rev 3 AD-B13, B1.2) and adds
-- alarm_transition, incident and system_setting plus two audit_event indexes; mirror of PG 0009_alarms_v2.
-- Additive: no existing column is dropped or retyped, W5 rows stay valid. Adds the alarm extremes for the ITIC
-- and alarm-window trend views (X0.3): extreme_value (backfilled from peak_value) and extreme_phase (L1/L2/L3).
-- Types per docs/db-contract.md: identifiers varchar BIN2, uuid as char(36) BIN2 with a format CHECK,
-- datetime2(6) UTC, JSON as nvarchar(max) + ISJSON, boolean as bit.

-- ---------------------------------------------------------------- alarm_rule
ALTER TABLE app.alarm_rule ADD
  name               nvarchar(200) NOT NULL CONSTRAINT df_alarm_rule_name DEFAULT (N''),
  category           varchar(32)   COLLATE Latin1_General_100_BIN2 NOT NULL CONSTRAINT df_alarm_rule_category DEFAULT ('general'),
  doc                nvarchar(max) NULL,                    -- NULL for W5 rows; the API synthesises it from params
  is_system_override bit           NOT NULL CONSTRAINT df_alarm_rule_sysov DEFAULT (0),
  revision           int           NOT NULL CONSTRAINT df_alarm_rule_revision DEFAULT (1),
  created_by         nvarchar(200) NULL,
  created_at         datetime2(6)  NOT NULL CONSTRAINT df_alarm_rule_created DEFAULT (SYSUTCDATETIME()),
  deleted_at         datetime2(6)  NULL;
GO

UPDATE app.alarm_rule SET category = CASE kind
    WHEN 'voltage_ln' THEN 'power_quality' WHEN 'frequency' THEN 'power_quality'
    WHEN 'power_factor' THEN 'power_quality' WHEN 'demand_mdi' THEN 'energy'
    WHEN 'comm_loss' THEN 'system_health' ELSE 'general' END;
UPDATE app.alarm_rule SET created_at = updated_at;
GO

ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_kind_check;
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_kind_check CHECK (kind IN (
  'voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss',
  'threshold', 'rate_of_change', 'stale', 'data_health', 'counter_reset', 'system', 'pf_min', 'derived_threshold'));
ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_priority_check;
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_priority_check CHECK (priority IN ('high', 'medium', 'low', 'info'));
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_category_check CHECK (category IN (
  'power_quality', 'energy', 'asset', 'diagnostics', 'system_health', 'general'));
ALTER TABLE app.alarm_rule ADD CONSTRAINT ck_alarm_rule_doc_json CHECK (doc IS NULL OR ISJSON(doc) = 1);
ALTER TABLE app.alarm_rule ADD CONSTRAINT alarm_rule_revision_check CHECK (revision >= 1);

-- Several rules of one kind may now exist per site and scope; only legacy (doc-less) rules keep the W5 uniqueness.
ALTER TABLE app.alarm_rule DROP CONSTRAINT alarm_rule_scope_key;
GO
CREATE UNIQUE INDEX alarm_rule_legacy_scope_key ON app.alarm_rule (site_id, kind, scope_node_id)
  WHERE doc IS NULL AND deleted_at IS NULL;
CREATE INDEX alarm_rule_site_enabled_idx ON app.alarm_rule (site_id, enabled);
GO

-- --------------------------------------------------------------------- alarm
ALTER TABLE app.alarm ADD
  level          varchar(8)    COLLATE Latin1_General_100_BIN2 NOT NULL CONSTRAINT df_alarm_level DEFAULT (''),
  category       varchar(32)   COLLATE Latin1_General_100_BIN2 NOT NULL CONSTRAINT df_alarm_category DEFAULT ('general'),
  rule_revision  int           NOT NULL CONSTRAINT df_alarm_rule_revision DEFAULT (0),
  extreme_value  float         NULL,                       -- worst value while active (ITIC magnitude)
  extreme_at     datetime2(6)  NULL,
  extreme_phase  varchar(2)    COLLATE Latin1_General_100_BIN2 NULL,   -- L1, L2 or L3; NULL when not phase specific
  last_pickup_at datetime2(6)  NULL,
  shelved_until  datetime2(6)  NULL,
  shelved_by     nvarchar(200) NULL,
  shelve_note    nvarchar(500) NULL,
  suppressed     bit           NOT NULL CONSTRAINT df_alarm_suppressed DEFAULT (0),
  incident_id    char(36)      COLLATE Latin1_General_100_BIN2 NULL,   -- no FK: incidents can be purged on their own
  chattering     bit           NOT NULL CONSTRAINT df_alarm_chattering DEFAULT (0),
  revision       int           NOT NULL CONSTRAINT df_alarm_revision DEFAULT (1);
GO

UPDATE app.alarm SET
  category = CASE kind
    WHEN 'voltage_ln' THEN 'power_quality' WHEN 'frequency' THEN 'power_quality'
    WHEN 'power_factor' THEN 'power_quality' WHEN 'demand_mdi' THEN 'energy'
    WHEN 'comm_loss' THEN 'system_health' ELSE 'general' END,
  extreme_value = peak_value,
  last_pickup_at = started_at;
GO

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
ALTER TABLE app.alarm ADD CONSTRAINT alarm_incident_id_check CHECK (incident_id IS NULL OR incident_id LIKE '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]');
GO

-- One active alarm per rule, meter and level (a site can have several rules of one kind).
DROP INDEX alarm_active_key ON app.alarm;
GO
CREATE UNIQUE INDEX alarm_active_key ON app.alarm (rule_id, device_id, level) WHERE state = 'active';
CREATE INDEX alarm_site_state_ack_idx ON app.alarm (site_id, state, acknowledged_at, priority);
CREATE INDEX alarm_pickup_idx ON app.alarm (last_pickup_at DESC);
GO

-- ----------------------------------------------------------- alarm_transition
CREATE SEQUENCE app.alarm_transition_id_seq AS bigint START WITH 1 INCREMENT BY 1 MINVALUE 1 NO CYCLE NO CACHE;
GO
CREATE TABLE app.alarm_transition (
  id          bigint        NOT NULL CONSTRAINT df_alarm_transition_id DEFAULT (NEXT VALUE FOR app.alarm_transition_id_seq),
  alarm_id    char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  site_id     varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  [time]      datetime2(6)  NOT NULL CONSTRAINT df_alarm_transition_time DEFAULT (SYSUTCDATETIME()),
  kind        varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  value       float         NULL,
  actor_id    char(36)      COLLATE Latin1_General_100_BIN2 NULL,   -- no FK: rows outlive the user; actor_name keeps who it was
  actor_name  nvarchar(200) NULL,
  note        nvarchar(500) NULL,
  CONSTRAINT pk_alarm_transition PRIMARY KEY CLUSTERED (id),
  CONSTRAINT fk_alarm_transition_alarm FOREIGN KEY (alarm_id) REFERENCES app.alarm (id) ON DELETE CASCADE,
  CONSTRAINT fk_alarm_transition_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT alarm_transition_kind_check CHECK (kind IN
    ('pickup', 'dropout', 'ack', 'shelve', 'unshelve', 'extreme', 'suppress', 'unsuppress')),
  CONSTRAINT alarm_transition_actor_check CHECK (actor_id IS NULL OR actor_id LIKE '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]')
);
GO
CREATE INDEX alarm_transition_time_idx ON app.alarm_transition ([time] DESC);
CREATE INDEX alarm_transition_alarm_idx ON app.alarm_transition (alarm_id, [time] DESC);
CREATE INDEX alarm_transition_site_idx ON app.alarm_transition (site_id, [time] DESC);
GO

-- ------------------------------------------------------------------ incident
CREATE TABLE app.incident (
  id            char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  site_id       varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  signature     varchar(256)  COLLATE Latin1_General_100_BIN2 NOT NULL,
  category      varchar(32)   COLLATE Latin1_General_100_BIN2 NOT NULL CONSTRAINT df_incident_category DEFAULT ('general'),
  title         nvarchar(200) NOT NULL,
  started_at    datetime2(6)  NOT NULL,
  ended_at      datetime2(6)  NULL,
  max_priority  varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  alarm_count   int           NOT NULL CONSTRAINT df_incident_alarm_count DEFAULT (0),
  device_count  int           NOT NULL CONSTRAINT df_incident_device_count DEFAULT (0),
  CONSTRAINT pk_incident PRIMARY KEY CLUSTERED (id),
  CONSTRAINT fk_incident_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT incident_id_check CHECK (id LIKE '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  CONSTRAINT incident_category_check CHECK (category IN (
    'power_quality', 'energy', 'asset', 'diagnostics', 'system_health', 'general')),
  CONSTRAINT incident_priority_check CHECK (max_priority IN ('high', 'medium', 'low', 'info')),
  CONSTRAINT incident_counts_check CHECK (alarm_count >= 0 AND device_count >= 0)
);
GO
CREATE INDEX incident_site_started_idx ON app.incident (site_id, started_at DESC);
CREATE INDEX incident_ended_idx ON app.incident (ended_at);
GO

-- ------------------------------------------------------------ system_setting
CREATE TABLE app.system_setting (
  [key]       varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  value       nvarchar(max) NOT NULL,                   -- object or array, e.g. {"v": 730}: ISJSON rejects bare scalars
  updated_by  nvarchar(200) NULL,
  updated_at  datetime2(6)  NOT NULL CONSTRAINT df_system_setting_updated DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_system_setting PRIMARY KEY CLUSTERED ([key]),
  CONSTRAINT ck_system_setting_value_json CHECK (ISJSON(value) = 1)
);
GO

-- ---------------------------------------------------------------- audit_event
CREATE INDEX audit_event_action_time_idx ON app.audit_event (action, [time] DESC);
CREATE INDEX audit_event_actor_time_idx ON app.audit_event (actor_name, [time] DESC);
GO

-- the schema-level grant of 0008 covers the new tables; sequences need their own grant
GRANT UPDATE ON OBJECT::app.alarm_transition_id_seq TO ems_app_role;
GO
