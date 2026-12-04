-- 0010_hierarchy_diagram.down.sql : reverse of 0010_hierarchy_diagram.up.sql.
-- Refuses to run while supply or transformer nodes exist (they cannot be represented by the old kind check and
-- deleting them would silently reshape the saved hierarchy): delete them in Setup > Hierarchy first.
-- Documented data loss otherwise: the icon, rating_kv and rating_kva columns of every node.

DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM app.hierarchy_node WHERE kind IN ('supply', 'transformer');
  IF n > 0 THEN
    RAISE EXCEPTION '0010_hierarchy_diagram down: % supply/transformer node(s) exist in app.hierarchy_node; remove them from the hierarchy first', n;
  END IF;
END $$;

ALTER TABLE app.hierarchy_node
  DROP CONSTRAINT hierarchy_node_rating_kva_check,
  DROP CONSTRAINT hierarchy_node_rating_kv_check,
  DROP CONSTRAINT hierarchy_node_icon_check;

ALTER TABLE app.hierarchy_node
  DROP COLUMN rating_kva,
  DROP COLUMN rating_kv,
  DROP COLUMN icon;

ALTER TABLE app.hierarchy_node DROP CONSTRAINT hierarchy_node_kind_check;
ALTER TABLE app.hierarchy_node
  ADD CONSTRAINT hierarchy_node_kind_check CHECK (kind IN ('site', 'area', 'feeder', 'meter'));
