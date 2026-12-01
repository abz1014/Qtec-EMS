-- dev-bootstrap.sql : one-time local dev setup. Run as a superuser:
--   psql -U postgres -f dev-bootstrap.sql
-- Already done on this PC by T0; kept for setting up other machines.
-- No password literal: \password prompts interactively.
CREATE ROLE ems LOGIN;
\password ems
CREATE DATABASE ems_dev OWNER ems;
\c ems_dev
CREATE EXTENSION IF NOT EXISTS timescaledb;
