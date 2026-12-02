-- 0001_core_meta.up.sql : canonical SQL Server schema, part 1: site, device, tag, config_revision.
-- Mirrors db/migrations 0001 + 0005 (PostgreSQL). Contract rules: docs/db-contract.md.
--   * identifiers (id, device_id, [key], kind ...) are varchar COLLATE Latin1_General_100_BIN2:
--     case-sensitive, code-point order, same equality as PostgreSQL text.
--   * every timestamp is UTC, datetime2(6).
--   * jsonb maps to nvarchar(max) with CHECK (ISJSON(col) = 1).
--   * serial/bigserial map to a SEQUENCE used as column DEFAULT, so explicit ids can be
--     inserted without IDENTITY_INSERT.
-- Files are split on GO lines by the appliers. Each file runs in one transaction.

CREATE SEQUENCE dbo.tag_id_seq AS int START WITH 1 INCREMENT BY 1 MINVALUE 1 NO CYCLE NO CACHE;
GO

CREATE SEQUENCE dbo.config_revision_id_seq AS bigint START WITH 1 INCREMENT BY 1 MINVALUE 1 NO CYCLE NO CACHE;
GO

CREATE TABLE dbo.site (
  id          varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  name        nvarchar(200) NOT NULL,
  timezone    varchar(64)   NOT NULL CONSTRAINT df_site_timezone DEFAULT ('Asia/Karachi'),
  created_at  datetime2(6)  NOT NULL CONSTRAINT df_site_created_at DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_site PRIMARY KEY CLUSTERED (id) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE TABLE dbo.device (
  id          varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,          -- e.g. 'mtr-10'
  site_id     varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  name        nvarchar(200) NOT NULL,
  template    varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  unit_id     smallint      NOT NULL,
  connection  nvarchar(200) NOT NULL,
  enabled     bit           NOT NULL CONSTRAINT df_device_enabled DEFAULT (1),
  meta        nvarchar(max) NOT NULL CONSTRAINT df_device_meta DEFAULT (N'{}'),
  CONSTRAINT pk_device PRIMARY KEY CLUSTERED (id) WITH (DATA_COMPRESSION = PAGE),
  CONSTRAINT fk_device_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT ck_device_meta_json CHECK (ISJSON(meta) = 1)
);
GO

CREATE INDEX ix_device_site ON dbo.device (site_id) WITH (DATA_COMPRESSION = PAGE);
GO

CREATE TABLE dbo.tag (
  id          int           NOT NULL CONSTRAINT df_tag_id DEFAULT (NEXT VALUE FOR dbo.tag_id_seq),
  device_id   varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  [key]       varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,          -- e.g. 'p_total'
  unit        varchar(32)   COLLATE Latin1_General_100_BIN2 NULL,
  is_counter  bit           NOT NULL CONSTRAINT df_tag_is_counter DEFAULT (0),
  meta        nvarchar(max) NOT NULL CONSTRAINT df_tag_meta DEFAULT (N'{}'),
  CONSTRAINT pk_tag PRIMARY KEY CLUSTERED (id) WITH (DATA_COMPRESSION = PAGE),
  CONSTRAINT fk_tag_device FOREIGN KEY (device_id) REFERENCES dbo.device (id),
  CONSTRAINT uq_tag_device_key UNIQUE (device_id, [key]) WITH (DATA_COMPRESSION = PAGE),
  CONSTRAINT ck_tag_meta_json CHECK (ISJSON(meta) = 1)
);
GO

CREATE TABLE dbo.config_revision (
  id                bigint        NOT NULL CONSTRAINT df_config_revision_id DEFAULT (NEXT VALUE FOR dbo.config_revision_id_seq),
  site_id           varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  sha256            char(64)      COLLATE Latin1_General_100_BIN2 NOT NULL,    -- hex sha256 of the canonical spec JSON
  spec              nvarchar(max) NOT NULL,
  first_applied_at  datetime2(6)  NOT NULL CONSTRAINT df_config_revision_applied DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_config_revision PRIMARY KEY CLUSTERED (id) WITH (DATA_COMPRESSION = PAGE),
  CONSTRAINT fk_config_revision_site FOREIGN KEY (site_id) REFERENCES dbo.site (id),
  CONSTRAINT ck_config_revision_spec_json CHECK (ISJSON(spec) = 1)
);
GO

CREATE INDEX config_revision_site_idx ON dbo.config_revision (site_id, id DESC) WITH (DATA_COMPRESSION = PAGE);
GO
