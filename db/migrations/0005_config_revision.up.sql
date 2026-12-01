-- 0005_config_revision.up.sql : versioned site configuration, kept apart from
-- the time series. store.Sync appends a row whenever the synced site/device/tag
-- spec differs from the site's latest revision (latest = highest id). A revert to
-- an earlier config therefore creates a new row; sha256 is deliberately NOT unique.
CREATE TABLE config_revision (
  id               bigserial PRIMARY KEY,
  site_id          text NOT NULL REFERENCES site(id),
  sha256           text NOT NULL,              -- hex sha256 of the canonical spec JSON
  spec             jsonb NOT NULL,
  first_applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX config_revision_site_idx ON config_revision (site_id, id DESC);
