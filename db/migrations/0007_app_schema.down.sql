-- 0007_app_schema.down.sql : reverse of 0007_app_schema.up.sql.
-- Drops the whole `app` schema (users, sessions, hierarchy, library items: app data is lost).
-- The role ems_app_rw is cluster-wide and stays, but loses every privilege in this database.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app_rw') THEN
    DROP OWNED BY ems_app_rw;
  END IF;
END $$;
DROP SCHEMA IF EXISTS app CASCADE;
