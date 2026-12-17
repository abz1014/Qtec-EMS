-- 0023_production_calendar.up.sql : production day and shifts as a site setting (plan item F-1, owner answers 2026-12-17).
-- PostgreSQL only; SQL Server stays frozen at version 15 (no db/mssql twin): there the default rule is used.
-- The number 0023 is the next free one: 0021 and 0022 belong to open PRs (#304, #286); it may need a rename at merge.
-- One row = one rule of a site's production calendar: the day start and the shift list (name, start, length), and the
-- production-day label (a site-local date) from which it applies. effective_from NULL means "from the beginning": exactly
-- one row per site has it. A rule stays in force until the next one starts, so a change takes effect from a date and
-- never rewrites past days. Times are site-local wall times; the cuts are made in the site's time zone (site.timezone)
-- by the API helper, so nothing here assumes a UTC offset. Every existing site gets the default rule: 06:00, shifts
-- A 06-14, B 14-22, C 22-06. The shifts must tile the 24 h (checked by the API; the database keeps the shape only).
-- No Timescale objects, so no `-- ems:pause-jobs` marker.
-- Down: drops the table (documented loss: every rule, including later ones; sites then use the built-in default).

CREATE TABLE app.production_calendar_rule (
  id             uuid        PRIMARY KEY,
  site_id        text        NOT NULL REFERENCES site(id),
  effective_from date,
  day_start      text        NOT NULL CONSTRAINT production_calendar_day_start_chk
                             CHECK (day_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  shifts         jsonb       NOT NULL CONSTRAINT production_calendar_shifts_chk
                             CHECK (jsonb_typeof(shifts) = 'array' AND jsonb_array_length(shifts) BETWEEN 1 AND 12),
  created_at     timestamptz NOT NULL,
  created_by     text,
  updated_at     timestamptz NOT NULL,
  updated_by     text
);
CREATE UNIQUE INDEX production_calendar_rule_from_uq
  ON app.production_calendar_rule (site_id, effective_from) WHERE effective_from IS NOT NULL;
CREATE UNIQUE INDEX production_calendar_rule_first_uq
  ON app.production_calendar_rule (site_id) WHERE effective_from IS NULL;

INSERT INTO app.production_calendar_rule
       (id, site_id, effective_from, day_start, shifts, created_at, created_by, updated_at, updated_by)
SELECT gen_random_uuid(), s.id, NULL, '06:00',
       '[{"name":"A","start":"06:00","lengthMinutes":480},
         {"name":"B","start":"14:00","lengthMinutes":480},
         {"name":"C","start":"22:00","lengthMinutes":480}]'::jsonb,
       now(), 'migration 0023', now(), 'migration 0023'
  FROM site s;

GRANT SELECT, INSERT, UPDATE, DELETE ON app.production_calendar_rule TO ems_app_rw;
