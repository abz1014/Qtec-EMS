-- 0015_app_reports.up.sql : server-made report runs and the KPI denominators (Wave 5, B5.2).
-- report_run keeps one row per requested report (queued -> running -> done | failed | cancelled) and, for a done run,
-- the file itself (file_bytes, at most 20 MiB). requested_by is the user id (FK, ON DELETE CASCADE): a deleted user's
-- runs and files go with the user; the audit rows of those runs stay (audit rows carry no FK). The list queries never
-- select file_bytes. params is the request as JSON text and is never read by SQL. The API purges runs after 90 days,
-- 50 rows per delete (rows hold up to 20 MiB each).
-- kpi_denominator holds user-entered denominators (production units, floor area, ...) per site, id and period; the
-- API turns a site ISO period start into the UTC instant stored here. entered_by is a display-name label with no FK, so
-- a deleted user's entries stay with the name they had.
-- App schema only, no Timescale objects, so no `-- ems:pause-jobs` marker.
-- Mirror: MSSQL 0015_app_reports. Down: drops only these two tables (documented loss: the runs, their files and the
-- denominators).

CREATE TABLE app.report_run (
  id           uuid        PRIMARY KEY,
  site_id      text        NOT NULL,
  template     text        NOT NULL CONSTRAINT report_run_template_chk
                 CHECK (template IN ('energy_usage', 'demand_mdi', 'power_factor', 'data_health', 'alarm_summary', 'co2')),
  format       text        NOT NULL CONSTRAINT report_run_format_chk CHECK (format IN ('pdf', 'xlsx', 'csv')),
  status       text        NOT NULL CONSTRAINT report_run_status_chk
                 CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  params       text        NOT NULL,
  error        text        CONSTRAINT report_run_error_chk CHECK (char_length(error) <= 500),
  requested_by uuid        NOT NULL REFERENCES app.app_user(id) ON DELETE CASCADE,
  requested_at timestamptz NOT NULL,
  started_at   timestamptz,
  finished_at  timestamptz,
  file_name    text,
  file_size    integer     CONSTRAINT report_run_file_size_chk CHECK (file_size BETWEEN 0 AND 20971520),
  file_bytes   bytea       CONSTRAINT report_run_file_bytes_chk CHECK (octet_length(file_bytes) <= 20971520)
);
CREATE INDEX report_run_user_idx ON app.report_run (requested_by, requested_at DESC);
CREATE INDEX report_run_time_idx ON app.report_run (requested_at);

CREATE TABLE app.kpi_denominator (
  site_id      text             NOT NULL,
  id           text             NOT NULL,
  period_start timestamptz      NOT NULL,
  name         text             NOT NULL,
  unit         text             NOT NULL,
  period_grain text             NOT NULL CONSTRAINT kpi_denominator_grain_chk CHECK (period_grain IN ('day', 'month', 'year')),
  value        double precision NOT NULL CONSTRAINT kpi_denominator_value_chk CHECK (value > 0),
  entered_by   text,
  entered_at   timestamptz,
  PRIMARY KEY (site_id, id, period_start)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON app.report_run, app.kpi_denominator TO ems_app_rw;
