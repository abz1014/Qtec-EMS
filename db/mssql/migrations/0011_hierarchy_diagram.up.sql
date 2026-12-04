-- 0011_hierarchy_diagram.up.sql : SQL Server equivalent of PostgreSQL 0010_hierarchy_diagram (task A2a).
-- Adds the non-metered kinds supply and transformer, a presentation icon on any node and the ratings
-- rating_kv (supply, transformer) and rating_kva (transformer). Non-metered nodes carry no device and no energy.

ALTER TABLE app.hierarchy_node DROP CONSTRAINT hierarchy_node_kind_check;
GO
ALTER TABLE app.hierarchy_node
  ADD CONSTRAINT hierarchy_node_kind_check
    CHECK (kind IN ('site', 'area', 'feeder', 'meter', 'supply', 'transformer'));
GO

ALTER TABLE app.hierarchy_node ADD
  icon       varchar(16) COLLATE Latin1_General_100_BIN2 NULL,
  rating_kv  float NULL,
  rating_kva float NULL;
GO

ALTER TABLE app.hierarchy_node ADD
  CONSTRAINT hierarchy_node_icon_check
    CHECK (icon IS NULL OR icon IN ('motor', 'process', 'fan', 'pump', 'lighting', 'building', 'generic')),
  CONSTRAINT hierarchy_node_rating_kv_check
    CHECK (rating_kv IS NULL OR (rating_kv > 0 AND kind IN ('supply', 'transformer'))),
  CONSTRAINT hierarchy_node_rating_kva_check
    CHECK (rating_kva IS NULL OR (rating_kva > 0 AND kind = 'transformer'));
GO
