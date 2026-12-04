-- 0010_hierarchy_diagram.up.sql : hierarchy storage for the one-line diagram (task A2a, contracts #112).
-- Adds the non-metered kinds supply and transformer, a presentation icon on any node and the ratings
-- rating_kv (supply, transformer) and rating_kva (transformer). Non-metered nodes carry no device and no
-- energy: every energy, balance and counting computation ignores them.
-- SQL Server equivalent: 0011_hierarchy_diagram.

ALTER TABLE app.hierarchy_node DROP CONSTRAINT hierarchy_node_kind_check;
ALTER TABLE app.hierarchy_node
  ADD CONSTRAINT hierarchy_node_kind_check
    CHECK (kind IN ('site', 'area', 'feeder', 'meter', 'supply', 'transformer'));

ALTER TABLE app.hierarchy_node
  ADD COLUMN icon       text,
  ADD COLUMN rating_kv  double precision,
  ADD COLUMN rating_kva double precision;

ALTER TABLE app.hierarchy_node
  ADD CONSTRAINT hierarchy_node_icon_check
    CHECK (icon IS NULL OR icon IN ('motor', 'process', 'fan', 'pump', 'lighting', 'building', 'generic')),
  ADD CONSTRAINT hierarchy_node_rating_kv_check
    CHECK (rating_kv IS NULL OR (rating_kv > 0 AND kind IN ('supply', 'transformer'))),
  ADD CONSTRAINT hierarchy_node_rating_kva_check
    CHECK (rating_kva IS NULL OR (rating_kva > 0 AND kind = 'transformer'));
