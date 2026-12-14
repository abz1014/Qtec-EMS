-- 0015_app_reports.up.sql : server-made report runs and the KPI denominators (Wave 5, B5.2); mirror of PG
-- 0015_app_reports. report_run keeps one row per requested report and, for a done run, the file (file_bytes, at most
-- 20 MiB). requested_by is the user id (FK, ON DELETE CASCADE): a deleted user's runs and files go with the user; audit
-- rows carry no FK and stay. params is JSON stored as text and never read by SQL. The API purges runs after 90 days,
-- 50 rows per delete. kpi_denominator holds user-entered denominators per site, id and period (period_start is the UTC
-- instant of the site period start); entered_by is a display-name label with no FK.
-- Types per docs/db-contract.md 3.5: identifiers varchar/char BIN2, datetime2(6) UTC. Down drops only these two tables.

CREATE TABLE app.report_run (
  id           char(36)       COLLATE Latin1_General_100_BIN2 NOT NULL,
  site_id      varchar(64)    COLLATE Latin1_General_100_BIN2 NOT NULL,
  template     varchar(32)    COLLATE Latin1_General_100_BIN2 NOT NULL,
  format       varchar(8)     COLLATE Latin1_General_100_BIN2 NOT NULL,
  status       varchar(16)    COLLATE Latin1_General_100_BIN2 NOT NULL,
  params       nvarchar(max)  NOT NULL,
  error        nvarchar(500)  NULL,
  requested_by char(36)       COLLATE Latin1_General_100_BIN2 NOT NULL,
  requested_at datetime2(6)   NOT NULL,
  started_at   datetime2(6)   NULL,
  finished_at  datetime2(6)   NULL,
  file_name    nvarchar(200)  NULL,
  file_size    int            NULL,
  file_bytes   varbinary(max) NULL,
  CONSTRAINT pk_report_run PRIMARY KEY CLUSTERED (id),
  CONSTRAINT fk_report_run_user FOREIGN KEY (requested_by) REFERENCES app.app_user (id) ON DELETE CASCADE,
  CONSTRAINT report_run_template_chk CHECK (template IN ('energy_usage', 'demand_mdi', 'power_factor', 'data_health', 'alarm_summary', 'co2')),
  CONSTRAINT report_run_format_chk CHECK (format IN ('pdf', 'xlsx', 'csv')),
  CONSTRAINT report_run_status_chk CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  CONSTRAINT report_run_file_size_chk CHECK (file_size BETWEEN 0 AND 20971520),
  CONSTRAINT report_run_file_bytes_chk CHECK (DATALENGTH(file_bytes) <= 20971520)
);
GO
CREATE INDEX report_run_user_idx ON app.report_run (requested_by, requested_at DESC);
CREATE INDEX report_run_time_idx ON app.report_run (requested_at);
GO

CREATE TABLE app.kpi_denominator (
  site_id      varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  id           varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  period_start datetime2(6)  NOT NULL,
  name         nvarchar(120) NOT NULL,
  unit         nvarchar(32)  NOT NULL,
  period_grain varchar(8)    COLLATE Latin1_General_100_BIN2 NOT NULL,
  value        float         NOT NULL,
  entered_by   nvarchar(200) NULL,
  entered_at   datetime2(6)  NULL,
  CONSTRAINT pk_kpi_denominator PRIMARY KEY CLUSTERED (site_id, id, period_start),
  CONSTRAINT kpi_denominator_grain_chk CHECK (period_grain IN ('day', 'month', 'year')),
  CONSTRAINT kpi_denominator_value_chk CHECK (value > 0)
);
GO
-- the schema-level grant of 0008 covers the new tables
