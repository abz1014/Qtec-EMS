-- 0009_alarms.up.sql : alarms-lite tables in schema app (W5); mirror of PG 0008_alarms.
-- Types per docs/db-contract.md: identifiers varchar BIN2, uuid as char(36) BIN2 with a format CHECK,
-- datetime2(6) UTC, JSON as nvarchar(max) + ISJSON, boolean as bit.

CREATE TABLE app.alarm_rule (
  id             char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  site_id        varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  kind           varchar(32)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  scope_node_id  varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL CONSTRAINT df_alarm_rule_scope DEFAULT (''),
  enabled        bit           NOT NULL CONSTRAINT df_alarm_rule_enabled DEFAULT (1),
  priority       varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  params         nvarchar(max) NOT NULL CONSTRAINT df_alarm_rule_params DEFAULT (N'{}'),
  raise_delay_s  int           NOT NULL CONSTRAINT df_alarm_rule_raise DEFAULT (5),
  clear_delay_s  int           NOT NULL CONSTRAINT df_alarm_rule_clear DEFAULT (10),
  updated_at     datetime2(6)  NOT NULL CONSTRAINT df_alarm_rule_updated DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_alarm_rule PRIMARY KEY CLUSTERED (id),
  CONSTRAINT fk_alarm_rule_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT alarm_rule_scope_key UNIQUE (site_id, kind, scope_node_id),
  CONSTRAINT alarm_rule_id_check CHECK (id LIKE '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  CONSTRAINT alarm_rule_kind_check CHECK (kind IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss')),
  CONSTRAINT alarm_rule_priority_check CHECK (priority IN ('high', 'medium', 'low')),
  CONSTRAINT ck_alarm_rule_params_json CHECK (ISJSON(params) = 1),
  CONSTRAINT alarm_rule_delay_check CHECK (raise_delay_s >= 0 AND clear_delay_s >= 0)
);
GO

CREATE TABLE app.alarm (
  id               char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  site_id          varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  rule_id          char(36)      COLLATE Latin1_General_100_BIN2 NULL,   -- no FK: history outlives a deleted rule
  kind             varchar(32)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  device_id        varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL CONSTRAINT df_alarm_device DEFAULT (''),
  priority         varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  state            varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  started_at       datetime2(6)  NOT NULL,
  cleared_at       datetime2(6)  NULL,
  peak_value       float         NULL,
  last_value       float         NULL,
  threshold        float         NULL,
  unit             varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL CONSTRAINT df_alarm_unit DEFAULT (''),
  tag_key          varchar(64)   COLLATE Latin1_General_100_BIN2 NULL,
  direction        varchar(8)    COLLATE Latin1_General_100_BIN2 NOT NULL,
  detail           nvarchar(max) NOT NULL CONSTRAINT df_alarm_detail DEFAULT (N'{}'),
  acknowledged_at  datetime2(6)  NULL,
  acknowledged_by  nvarchar(200) NULL,
  ack_note         nvarchar(500) NULL,
  CONSTRAINT pk_alarm PRIMARY KEY CLUSTERED (id),
  CONSTRAINT fk_alarm_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT alarm_id_check CHECK (id LIKE '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  CONSTRAINT alarm_kind_check CHECK (kind IN ('voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss')),
  CONSTRAINT alarm_priority_check CHECK (priority IN ('high', 'medium', 'low')),
  CONSTRAINT alarm_state_check CHECK (state IN ('active', 'cleared')),
  CONSTRAINT alarm_direction_check CHECK (direction IN ('low', 'high', 'lost')),
  CONSTRAINT ck_alarm_detail_json CHECK (ISJSON(detail) = 1),
  CONSTRAINT alarm_cleared_check CHECK ((state = 'cleared' AND cleared_at IS NOT NULL) OR (state = 'active' AND cleared_at IS NULL))
);
GO
CREATE INDEX alarm_site_started_idx ON app.alarm (site_id, started_at DESC, id DESC);
CREATE INDEX alarm_site_state_idx ON app.alarm (site_id, state);
-- one active alarm per site, kind and meter (the evaluator relies on it)
CREATE UNIQUE INDEX alarm_active_key ON app.alarm (site_id, kind, device_id) WHERE state = 'active';
GO
-- the schema-level grant of 0008 (SELECT, INSERT, UPDATE, DELETE ON SCHEMA::app) already covers the new tables
