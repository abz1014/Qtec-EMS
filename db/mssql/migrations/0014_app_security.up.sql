-- 0014_app_security.up.sql : password history and the persistent login throttle (Wave 4, B4.4; rev3 G7 and G8);
-- mirror of PG 0014_app_security. password_history keeps the newest password hashes of each user (argon2id) so the
-- API can refuse a reuse of the last N passwords; at most 24 rows per user, deleted with the user. login_attempt keeps
-- the failed logins per client address so the per-IP throttle survives a restart. If either table is missing the API
-- keeps working with the in-memory limiter and reports loginLimiter "memory" on /health.
-- Types per docs/db-contract.md: identifiers varchar/char BIN2, datetime2(6) UTC. Down drops only these two tables.

CREATE TABLE app.password_history (
  id            bigint        IDENTITY(1,1) NOT NULL,
  user_id       char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  password_hash varchar(255)  COLLATE Latin1_General_100_BIN2 NOT NULL,
  created_at    datetime2(6)  NOT NULL CONSTRAINT df_password_history_created DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_password_history PRIMARY KEY CLUSTERED (id),
  CONSTRAINT fk_password_history_user FOREIGN KEY (user_id) REFERENCES app.app_user (id) ON DELETE CASCADE
);
GO
CREATE INDEX password_history_user_idx ON app.password_history (user_id, id DESC);
GO

CREATE TABLE app.login_attempt (
  id           bigint        IDENTITY(1,1) NOT NULL,
  [key]        varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  attempted_at datetime2(6)  NOT NULL CONSTRAINT df_login_attempt_time DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_login_attempt PRIMARY KEY CLUSTERED (id)
);
GO
CREATE INDEX login_attempt_key_idx ON app.login_attempt ([key], attempted_at);
CREATE INDEX login_attempt_time_idx ON app.login_attempt (attempted_at);
GO
-- the schema-level grant of 0008 covers the new tables
