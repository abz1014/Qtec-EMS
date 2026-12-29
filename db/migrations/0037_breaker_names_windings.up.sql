-- 0037_breaker_names_windings.up.sql : breaker names and transformer windings for the one-line diagram (owner,
-- 2026-12-29: "Yes, add them"). breaker_name is the name at the breaker in a node's drop (Q1, Q2), any node kind.
-- primary_winding and secondary_winding are delta or star, transformer nodes only, each may be there alone.
-- NULL means "not entered": nothing is filled in for existing rows.
-- PostgreSQL only: SQL Server is frozen at version 15 (OD-09), so there is no db/mssql twin; there the API refuses
-- a tree that carries any of the three.
-- App schema only, no Timescale objects, so no `-- ems:pause-jobs` marker. Safe to run twice (a column that is
-- already there is skipped with its check).

ALTER TABLE app.hierarchy_node
  ADD COLUMN IF NOT EXISTS breaker_name text
    CONSTRAINT hierarchy_node_breaker_name_check
      CHECK (breaker_name IS NULL OR (char_length(breaker_name) BETWEEN 1 AND 16 AND breaker_name = btrim(breaker_name))),
  ADD COLUMN IF NOT EXISTS primary_winding text
    CONSTRAINT hierarchy_node_primary_winding_check
      CHECK (primary_winding IS NULL OR (primary_winding IN ('delta', 'star') AND kind = 'transformer')),
  ADD COLUMN IF NOT EXISTS secondary_winding text
    CONSTRAINT hierarchy_node_secondary_winding_check
      CHECK (secondary_winding IS NULL OR (secondary_winding IN ('delta', 'star') AND kind = 'transformer'));
