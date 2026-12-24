-- 0025_supply_type.down.sql : reverse of 0025_supply_type.up.sql.
-- Documented data loss: the supply type of every supply node (all supplies read as utility again).
ALTER TABLE app.hierarchy_node DROP CONSTRAINT hierarchy_node_supply_type_check;
ALTER TABLE app.hierarchy_node DROP COLUMN supply_type;
