-- 0035_incident_end_approximate.up.sql : marks an incident whose end time is not the real one (owner answers 196
-- and 201, plan item F-9b). An incident open when the service stopped is closed at the restart and marked here; the
-- mark goes when the recheck of the stored minutes gives the real end.
-- PostgreSQL only: SQL Server is frozen at version 15, so there is no db/mssql twin.

ALTER TABLE app.incident ADD COLUMN end_approximate boolean NOT NULL DEFAULT false;
