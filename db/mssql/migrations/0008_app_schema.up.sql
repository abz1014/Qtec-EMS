-- 0008_app_schema.up.sql : API-owned tables in schema app (EMS-DOC-003 AD-A1..AD-A4); mirror of PG 0007.
-- Types per docs/db-contract.md: identifiers varchar BIN2, uuid as char(36) BIN2 with a format CHECK,
-- datetime2(6) UTC, JSON as nvarchar(max) + ISJSON, boolean as bit, bigserial as a SEQUENCE default.
-- In hybrid option 2 these tables stay empty (sync streams do not carry them); see db-contract 3.5.

CREATE SCHEMA app AUTHORIZATION dbo;
GO

CREATE SEQUENCE app.audit_event_id_seq AS bigint START WITH 1 INCREMENT BY 1 MINVALUE 1 NO CYCLE NO CACHE;
CREATE SEQUENCE app.hierarchy_revision_id_seq AS bigint START WITH 1 INCREMENT BY 1 MINVALUE 1 NO CYCLE NO CACHE;
GO

CREATE TABLE app.app_user (
  id                   char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  username             varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  display_name         nvarchar(200) NOT NULL,
  role                 varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  password_hash        varchar(255)  COLLATE Latin1_General_100_BIN2 NOT NULL,   -- argon2id
  disabled             bit           NOT NULL CONSTRAINT df_app_user_disabled DEFAULT (0),
  failed_count         int           NOT NULL CONSTRAINT df_app_user_failed DEFAULT (0),
  locked_until         datetime2(6)  NULL,
  password_changed_at  datetime2(6)  NOT NULL CONSTRAINT df_app_user_pwchanged DEFAULT (SYSUTCDATETIME()),
  created_at           datetime2(6)  NOT NULL CONSTRAINT df_app_user_created DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_app_user PRIMARY KEY CLUSTERED (id),
  CONSTRAINT app_user_username_key UNIQUE (username),
  CONSTRAINT app_user_id_check CHECK (id LIKE '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  CONSTRAINT app_user_role_check CHECK (role IN ('viewer', 'operator', 'engineer', 'admin')),
  CONSTRAINT app_user_failed_count_check CHECK (failed_count >= 0)
);
GO

CREATE TABLE app.user_session (
  id            char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  user_id       char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  token_hash    char(64)      COLLATE Latin1_General_100_BIN2 NOT NULL,   -- lowercase hex sha256 of the cookie token
  created_at    datetime2(6)  NOT NULL CONSTRAINT df_user_session_created DEFAULT (SYSUTCDATETIME()),
  last_seen_at  datetime2(6)  NOT NULL CONSTRAINT df_user_session_seen DEFAULT (SYSUTCDATETIME()),
  expires_at    datetime2(6)  NOT NULL,
  ip            varchar(64)   NULL,
  user_agent    nvarchar(400) NULL,
  CONSTRAINT pk_user_session PRIMARY KEY CLUSTERED (id),
  CONSTRAINT fk_user_session_user FOREIGN KEY (user_id) REFERENCES app.app_user (id) ON DELETE CASCADE,
  CONSTRAINT user_session_token_hash_key UNIQUE (token_hash),
  CONSTRAINT user_session_id_check CHECK (id LIKE '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  CONSTRAINT user_session_token_hash_check CHECK (token_hash NOT LIKE '%[^0-9a-f]%')
);
GO
CREATE INDEX user_session_user_idx ON app.user_session (user_id);
CREATE INDEX user_session_expires_idx ON app.user_session (expires_at);
GO

-- No FK on actor_id: audit rows must outlive the user.
CREATE TABLE app.audit_event (
  id           bigint        NOT NULL CONSTRAINT df_audit_event_id DEFAULT (NEXT VALUE FOR app.audit_event_id_seq),
  [time]       datetime2(6)  NOT NULL CONSTRAINT df_audit_event_time DEFAULT (SYSUTCDATETIME()),
  actor_id     char(36)      COLLATE Latin1_General_100_BIN2 NULL,
  actor_name   nvarchar(200) NULL,
  action       varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  target_type  varchar(64)   COLLATE Latin1_General_100_BIN2 NULL,
  target_id    varchar(128)  COLLATE Latin1_General_100_BIN2 NULL,
  ip           varchar(64)   NULL,
  detail       nvarchar(max) NOT NULL CONSTRAINT df_audit_event_detail DEFAULT (N'{}'),
  CONSTRAINT pk_audit_event PRIMARY KEY CLUSTERED (id),
  CONSTRAINT ck_audit_event_detail_json CHECK (ISJSON(detail) = 1)
);
GO
CREATE INDEX audit_event_time_idx ON app.audit_event ([time] DESC);
GO

CREATE TABLE app.hierarchy_node (
  site_id     varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  id          varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,   -- slug, unique within the site
  parent_id   varchar(64)   COLLATE Latin1_General_100_BIN2 NULL,       -- NULL only for the site root
  kind        varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  name        nvarchar(200) NOT NULL,
  device_id   varchar(64)   COLLATE Latin1_General_100_BIN2 NULL,
  is_total    bit           NOT NULL CONSTRAINT df_hierarchy_node_total DEFAULT (0),
  sort_order  int           NOT NULL CONSTRAINT df_hierarchy_node_sort DEFAULT (0),
  path        varchar(850)  COLLATE Latin1_General_100_BIN2 NOT NULL,   -- e.g. /site1/prod/f3/
  depth       int           NOT NULL,
  CONSTRAINT pk_hierarchy_node PRIMARY KEY CLUSTERED (site_id, id),
  CONSTRAINT fk_hierarchy_node_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT hierarchy_node_parent_fk FOREIGN KEY (site_id, parent_id) REFERENCES app.hierarchy_node (site_id, id),
  CONSTRAINT fk_hierarchy_node_device FOREIGN KEY (device_id) REFERENCES dbo.device (id),
  CONSTRAINT hierarchy_node_kind_check CHECK (kind IN ('site', 'area', 'feeder', 'meter')),
  CONSTRAINT hierarchy_node_meter_device_check CHECK ((kind = 'meter' AND device_id IS NOT NULL) OR (kind <> 'meter' AND device_id IS NULL)),
  CONSTRAINT hierarchy_node_root_check CHECK ((kind = 'site' AND parent_id IS NULL) OR (kind <> 'site' AND parent_id IS NOT NULL)),
  CONSTRAINT hierarchy_node_total_check CHECK (is_total = 0 OR kind = 'meter'),
  CONSTRAINT hierarchy_node_depth_check CHECK (depth >= 0),
  CONSTRAINT hierarchy_node_path_key UNIQUE (site_id, path)
);
GO
-- a device is placed at most once per tree (otherwise the balance would double count it)
CREATE UNIQUE INDEX hierarchy_node_device_key ON app.hierarchy_node (device_id) WHERE device_id IS NOT NULL;
GO

CREATE TABLE app.hierarchy_revision (
  id          bigint        NOT NULL CONSTRAINT df_hierarchy_revision_id DEFAULT (NEXT VALUE FOR app.hierarchy_revision_id_seq),
  site_id     varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  sha256      char(64)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  doc         nvarchar(max) NOT NULL,
  created_by  nvarchar(200) NOT NULL,
  created_at  datetime2(6)  NOT NULL CONSTRAINT df_hierarchy_revision_created DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_hierarchy_revision PRIMARY KEY CLUSTERED (id),
  CONSTRAINT fk_hierarchy_revision_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT ck_hierarchy_revision_doc_json CHECK (ISJSON(doc) = 1)
);
GO
CREATE INDEX hierarchy_revision_site_idx ON app.hierarchy_revision (site_id, id DESC);
GO

CREATE TABLE app.library_item (
  id              char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  kind            varchar(32)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  scope           varchar(16)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  owner_id        char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  site_id         varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  name            nvarchar(200) NOT NULL,
  folder          nvarchar(200) NOT NULL CONSTRAINT df_library_item_folder DEFAULT (N''),
  doc             nvarchar(max) NOT NULL,
  schema_version  smallint      NOT NULL CONSTRAINT df_library_item_schema DEFAULT (1),
  revision        int           NOT NULL CONSTRAINT df_library_item_revision DEFAULT (1),
  created_at      datetime2(6)  NOT NULL CONSTRAINT df_library_item_created DEFAULT (SYSUTCDATETIME()),
  updated_at      datetime2(6)  NOT NULL CONSTRAINT df_library_item_updated DEFAULT (SYSUTCDATETIME()),
  deleted_at      datetime2(6)  NULL,
  CONSTRAINT pk_library_item PRIMARY KEY CLUSTERED (id),
  CONSTRAINT fk_library_item_owner FOREIGN KEY (owner_id) REFERENCES app.app_user (id),
  CONSTRAINT fk_library_item_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT library_item_id_check CHECK (id LIKE '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  CONSTRAINT library_item_kind_check CHECK (kind IN ('dashboard', 'trend', 'report', 'alarm_view')),
  CONSTRAINT library_item_scope_check CHECK (scope IN ('shared', 'private')),
  CONSTRAINT library_item_revision_check CHECK (revision >= 1),
  CONSTRAINT ck_library_item_doc_json CHECK (ISJSON(doc) = 1)
);
GO
CREATE INDEX library_item_lookup_idx ON app.library_item (kind, site_id, scope, owner_id);
GO

CREATE TABLE app.site_setting (
  site_id     varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  [key]       varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,   -- contract_mdi_kw, emission_factor_kg_per_kwh
  value       nvarchar(max) NOT NULL,
  updated_at  datetime2(6)  NOT NULL CONSTRAINT df_site_setting_updated DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_site_setting PRIMARY KEY CLUSTERED (site_id, [key]),
  CONSTRAINT fk_site_setting_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT ck_site_setting_value_json CHECK (ISJSON(value) = 1)
);
GO

-- Role for the API's app pool; the login/user that joins it is created at deployment (no secrets here).
IF DATABASE_PRINCIPAL_ID(N'ems_app_role') IS NULL CREATE ROLE ems_app_role AUTHORIZATION dbo;
GO
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::app TO ems_app_role;
GRANT UPDATE ON OBJECT::app.audit_event_id_seq TO ems_app_role;
GRANT UPDATE ON OBJECT::app.hierarchy_revision_id_seq TO ems_app_role;
GO
-- read access to history; no access to dbo.schema_migrations, sync.* or ops.*
GRANT SELECT ON OBJECT::dbo.site TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.device TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.tag TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.config_revision TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.sample TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.counter_reading TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.event TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.sample_1m TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.sample_1h TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.sample_1d TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.energy_1m TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.energy_1h TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.energy_1d TO ems_app_role;
GRANT SELECT ON OBJECT::dbo.energy_daily_v TO ems_app_role;
GO
