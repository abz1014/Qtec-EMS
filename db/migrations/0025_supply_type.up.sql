-- 0025_supply_type.up.sql : a supply node says where its power comes from (plan item F-2, owner answer A3, 2026-12-18).
-- Only incomers fed by a supply marked utility count for billing demand; generator and solar supplies never do.
-- Supplies that exist today become utility (the owner's default). Other node kinds carry no supply type.
-- PostgreSQL only: SQL Server is frozen at version 15 (OD-09), so there is no db/mssql twin; a SQL Server site
-- keeps treating every supply as utility (the reader's default).
-- App schema only, no Timescale objects, so no `-- ems:pause-jobs` marker.

ALTER TABLE app.hierarchy_node ADD COLUMN supply_type text;
ALTER TABLE app.hierarchy_node
  ADD CONSTRAINT hierarchy_node_supply_type_check
    CHECK (supply_type IS NULL OR (supply_type IN ('utility', 'generator', 'solar') AND kind = 'supply'));
UPDATE app.hierarchy_node SET supply_type = 'utility' WHERE kind = 'supply';
