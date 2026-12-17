-- 0023_production_calendar.down.sql : reverse of 0023_production_calendar.up.sql.
-- Documented data loss: every production calendar rule (the day start and shifts of every site). The API then uses the
-- built-in default (06:00, A/B/C) until the migration is applied again, which seeds the default rule per site.

DROP TABLE IF EXISTS app.production_calendar_rule;
