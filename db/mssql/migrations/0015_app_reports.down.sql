-- 0015_app_reports.down.sql : reverse of 0015_app_reports.up.sql.
-- Documented data loss: the report runs with their stored files, and the KPI denominators. Users, sessions, audit
-- rows, alarms and the 0014 security tables are not touched.

DROP TABLE IF EXISTS app.kpi_denominator;
GO
DROP TABLE IF EXISTS app.report_run;
GO
