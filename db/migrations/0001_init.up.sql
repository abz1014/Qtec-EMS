-- 0001_init.up.sql : Q-Tech EMS Phase 2 schema (TimescaleDB).
-- No BEGIN/COMMIT here: the apply script / migration tool wraps the file in a transaction.
--
-- Quality codes (smallint), used by sample.quality and counter_reading.quality:
--   0 good          value read and passed all checks
--   2 comm_fail     device/connection unreachable; value is NULL
--   3 bad_value     sentinel / NaN / Inf / out of range; value is NULL
--   4 config_error  tag could not be read (e.g. rejected register); value is NULL
--   1 stale         exists ONLY in the collector's live cache (computed on read);
--                   it is never stored, so the CHECK constraints exclude it.

CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE site (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  timezone    text NOT NULL DEFAULT 'Asia/Karachi',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE device (
  id          text PRIMARY KEY,               -- e.g. 'mtr-10'
  site_id     text NOT NULL REFERENCES site(id),
  name        text NOT NULL,
  template    text NOT NULL,
  unit_id     smallint NOT NULL,
  connection  text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  meta        jsonb NOT NULL DEFAULT '{}'      -- CT/PT ratio, location, serial no.
);

CREATE TABLE tag (
  id          serial PRIMARY KEY,
  device_id   text NOT NULL REFERENCES device(id),
  key         text NOT NULL,                  -- e.g. 'p_total'
  unit        text,
  is_counter  boolean NOT NULL DEFAULT false,
  meta        jsonb NOT NULL DEFAULT '{}',    -- register, type, block, verify (from template)
  UNIQUE (device_id, key)
);

-- Analog samples (Phase 2 writes slow-rate snapshots; Phase 3 adds aggregates)
CREATE TABLE sample (
  time        timestamptz NOT NULL,
  tag_id      integer NOT NULL REFERENCES tag(id),
  value       double precision,               -- NULL when quality is not good
  quality     smallint NOT NULL,              -- 0 good, 2 comm_fail, 3 bad_value, 4 config_error
  PRIMARY KEY (tag_id, time),
  CONSTRAINT sample_quality_check CHECK (quality IN (0,2,3,4))
);
SELECT create_hypertable('sample', by_range('time'));

-- Raw cumulative energy counters (never aggregated away)
CREATE TABLE counter_reading (
  time        timestamptz NOT NULL,
  tag_id      integer NOT NULL REFERENCES tag(id),
  value       numeric(20,0),                  -- raw integer, e.g. Wh; NULL when quality is not good
  quality     smallint NOT NULL,              -- 0 good, 2 comm_fail, 3 bad_value, 4 config_error
  PRIMARY KEY (tag_id, time),
  CONSTRAINT counter_reading_quality_check CHECK (quality IN (0,2,3,4))
);
SELECT create_hypertable('counter_reading', by_range('time'));

-- Events: comm loss/recovery, counter resets, block splits, service start/stop, ...
-- (id, time) primary key makes replay from the SQLite buffer idempotent.
CREATE TABLE event (
  id          uuid NOT NULL,
  time        timestamptz NOT NULL,
  device_id   text REFERENCES device(id),     -- NULL for service-level events
  kind        text NOT NULL,                  -- 'comm_fail', 'comm_restored', 'counter_reset', ...
  detail      jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (id, time)
);
SELECT create_hypertable('event', by_range('time'));
CREATE INDEX event_device_time_idx ON event (device_id, time DESC);
