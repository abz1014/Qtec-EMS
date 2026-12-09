-- 0014_app_security.up.sql : password history and the persistent login throttle (Wave 4, B4.4; rev3 G7 and G8).
-- password_history keeps the newest password hashes of each user (argon2id, never the password) so the API can refuse
-- a reuse of the last N passwords (setting password_history, B4.3a). The API keeps at most 24 rows per user (the
-- upper bound of the setting) and deletes them with the user.
-- login_attempt keeps the failed logins per client address (key = the IP the API saw) so the per-IP throttle survives a
-- restart. Rows older than the throttle window are purged by the API; a successful login deletes the key's rows.
-- If either table is missing or the database is unreachable, the API keeps working with the in-memory limiter and
-- reports loginLimiter "memory" on /health. App schema only, no Timescale objects, so no `-- ems:pause-jobs` marker.
-- Mirror: MSSQL 0014_app_security. Down: drops only these two tables (documented loss: the history and the counts).

CREATE TABLE app.password_history (
  id            bigserial   PRIMARY KEY,
  user_id       uuid        NOT NULL REFERENCES app.app_user(id) ON DELETE CASCADE,
  password_hash text        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_history_user_idx ON app.password_history (user_id, id DESC);

CREATE TABLE app.login_attempt (
  id           bigserial   PRIMARY KEY,
  key          text        NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempt_key_idx ON app.login_attempt (key, attempted_at);
CREATE INDEX login_attempt_time_idx ON app.login_attempt (attempted_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON app.password_history, app.login_attempt TO ems_app_rw;
GRANT USAGE, SELECT ON SEQUENCE app.password_history_id_seq, app.login_attempt_id_seq TO ems_app_rw;
