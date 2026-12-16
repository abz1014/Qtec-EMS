-- 0019_tariff_version.up.sql : tariff versions with a start date (plan item C-3, gap DB-H5, owner decision OD-06).
-- PostgreSQL only; SQL Server stays frozen at version 15 (no db/mssql twin). The number 0019 is the next free one after
-- 0018 (0017 and 0018 belong to open PRs); it may need a rename at merge time.
-- Each row is one set of rates (a TariffDoc as jsonb) and the instant it takes effect. effective_from NULL means "from
-- the beginning": exactly one row has it (version 1). Every other row starts on a whole site hour (the cost is computed
-- per hour). The single stored tariff (system_setting key tariff_doc) becomes version 1, so existing numbers stay the
-- same. The system_setting row is left in place and is no longer read on PostgreSQL once this table has a row.
-- No Timescale objects, so no `-- ems:pause-jobs` marker.
-- Down: drops the table (documented loss: every version after the first). The tariff_doc setting is kept up to date by
-- the old single save while there is one version, so a rollback returns the tariff of the last old-style save (or of
-- migration time when there was none); rates added only through versions are lost.

CREATE TABLE app.tariff_version (
  id             uuid        PRIMARY KEY,
  effective_from timestamptz,
  rates          jsonb       NOT NULL CONSTRAINT tariff_version_rates_chk CHECK (jsonb_typeof(rates) = 'object'),
  created_at     timestamptz NOT NULL,
  created_by     text,
  updated_at     timestamptz NOT NULL,
  updated_by     text,
  CONSTRAINT tariff_version_hour_chk
    CHECK (effective_from IS NULL OR date_trunc('hour', effective_from) = effective_from)
);
CREATE UNIQUE INDEX tariff_version_from_uq ON app.tariff_version (effective_from) WHERE effective_from IS NOT NULL;
CREATE UNIQUE INDEX tariff_version_first_uq ON app.tariff_version ((true)) WHERE effective_from IS NULL;

INSERT INTO app.tariff_version (id, effective_from, rates, created_at, created_by, updated_at, updated_by)
SELECT gen_random_uuid(), NULL, s.value -> 'v', now(), 'migration 0019', now(), 'migration 0019'
  FROM app.system_setting s
 WHERE s.key = 'tariff_doc' AND jsonb_typeof(s.value -> 'v') = 'object';

GRANT SELECT, INSERT, UPDATE, DELETE ON app.tariff_version TO ems_app_rw;
