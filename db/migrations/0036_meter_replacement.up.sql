-- 0036_meter_replacement.up.sql : which meter was at a place before, and until when (plan item F-11, piece R5-1;
-- owner answers Q7, 82 and 92, and items 58 and 59 of 2026-12-24, provisional). PostgreSQL only; SQL Server stays
-- frozen at version 15 (no db/mssql twin). It comes after 0035.
-- One row = at this tree node, old meter until old_end_at, new meter from new_start_at. The link keeps its own end:
-- turning the old meter on again (which clears its retirement date) does not change it. An undone row stays.
-- Nothing reads or writes the table yet, so no figure changes. node_id has no key to app.hierarchy_node: a tree save
-- rewrites the nodes.
-- Rules of one row are checks; "once old, once new" among rows not undone are unique indexes; same site, one chain per
-- place, time order along a chain, no loop (A > B > A) and undo of the newest link only are a trigger.
-- No Timescale objects, so no `-- ems:pause-jobs` marker.
-- Down: drops the table and the function (documented loss: every link).

CREATE TABLE app.meter_replacement (
  id            uuid             PRIMARY KEY,
  site_id       text             NOT NULL REFERENCES public.site(id) ON DELETE CASCADE,
  node_id       text             NOT NULL,
  old_device_id text             NOT NULL REFERENCES public.device(id) ON DELETE CASCADE,
  new_device_id text             NOT NULL REFERENCES public.device(id) ON DELETE CASCADE,
  old_end_at    timestamptz      NOT NULL,
  new_start_at  timestamptz      NOT NULL,
  -- record only (owner answer Q7): no figure is calculated from these
  old_final_kwh double precision,
  new_first_kwh double precision,
  old_ct_ratio  text,
  old_pt_ratio  text,
  new_ct_ratio  text,
  new_pt_ratio  text,
  new_serial    text,
  note          text,
  -- what an undo needs to put back (filled by the save, R5-6); all optional
  old_retired_at_before  timestamptz,
  old_retired_by_before  text,
  old_retired_set_at_before timestamptz,
  new_node_before        jsonb,
  bill_connection_before uuid,
  place_device_before        text,
  new_bill_connection_before uuid,
  created_at    timestamptz      NOT NULL DEFAULT now(),
  created_by    text,
  undone_at     timestamptz,
  undone_by     text,
  CONSTRAINT meter_replacement_two_meters_chk CHECK (old_device_id <> new_device_id),
  CONSTRAINT meter_replacement_order_chk CHECK (new_start_at >= old_end_at),
  -- whole minutes, whatever the session's time zone; this also refuses 'infinity'
  CONSTRAINT meter_replacement_minute_chk CHECK (
    extract(epoch FROM old_end_at) % 60 = 0 AND extract(epoch FROM new_start_at) % 60 = 0),
  -- NaN sorts above Infinity, so it is refused too
  CONSTRAINT meter_replacement_kwh_chk CHECK (
    old_final_kwh >= 0 AND old_final_kwh < 'Infinity' AND new_first_kwh >= 0 AND new_first_kwh < 'Infinity'),
  CONSTRAINT meter_replacement_text_chk CHECK (
    char_length(node_id) BETWEEN 1 AND 200
    AND char_length(old_ct_ratio) <= 40 AND char_length(old_pt_ratio) <= 40
    AND char_length(new_ct_ratio) <= 40 AND char_length(new_pt_ratio) <= 40
    AND char_length(new_serial) <= 80 AND char_length(note) <= 500),
  CONSTRAINT meter_replacement_undone_chk CHECK (
    (undone_by IS NULL OR undone_at IS NOT NULL) AND (undone_at IS NULL OR isfinite(undone_at)))
);
COMMENT ON COLUMN app.meter_replacement.old_retired_at_before IS
  'Retirement date of the old meter before this link was saved; empty = it had none';
COMMENT ON COLUMN app.meter_replacement.old_retired_by_before IS
  'Who had set that retirement date';
COMMENT ON COLUMN app.meter_replacement.new_node_before IS
  'The new meter''s own tree node, removed by the save; empty = the meter was unassigned';
COMMENT ON COLUMN app.meter_replacement.bill_connection_before IS
  'Utility connection of the old meter before the save moved it; empty = none. No key: the connection may be gone';
COMMENT ON COLUMN app.meter_replacement.place_device_before IS
  'Meter at the node before the save (the new meter may be there already); empty = none';
COMMENT ON COLUMN app.meter_replacement.new_bill_connection_before IS
  'Utility connection of the new meter before the save; empty = none. No key: the connection may be gone';
COMMENT ON COLUMN app.meter_replacement.old_retired_set_at_before IS
  'When that retirement date was entered';
CREATE UNIQUE INDEX meter_replacement_old_uq ON app.meter_replacement (old_device_id) WHERE undone_at IS NULL;
CREATE UNIQUE INDEX meter_replacement_new_uq ON app.meter_replacement (new_device_id) WHERE undone_at IS NULL;
CREATE INDEX meter_replacement_site_idx ON app.meter_replacement (site_id);

CREATE FUNCTION app.meter_replacement_check() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app, public AS $$
DECLARE
  v_device text;
BEGIN
  -- the checks below must see what other writers committed while this one waited for the lock
  IF current_setting('transaction_isolation') IN ('repeatable read', 'serializable') THEN
    RAISE EXCEPTION 'save or undo a replacement in READ COMMITTED' USING ERRCODE = 'invalid_transaction_state';
  END IF;
  -- writers of one site take turns, so two of them cannot each add one half of a loop, and a link cannot be added
  -- to a chain while its newest link is being undone
  PERFORM pg_advisory_xact_lock(hashtextextended('meter_replacement:' || NEW.site_id, 0));
  -- undone is final, for the stamp too: what was undone stays as the record
  IF TG_OP = 'UPDATE' THEN
    IF OLD.undone_at IS NOT NULL THEN
      RAISE EXCEPTION 'an undone replacement stays undone; save a new one'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'meter_replacement_undone_final';
    END IF;
  END IF;
  IF NEW.undone_at IS NOT NULL THEN
    -- only the newest link of a chain can be undone
    IF TG_OP = 'UPDATE' THEN
      IF OLD.undone_at IS NULL AND EXISTS (
        SELECT 1 FROM app.meter_replacement r
         WHERE r.id <> OLD.id AND r.undone_at IS NULL AND r.old_device_id = OLD.new_device_id
      ) THEN
        RAISE EXCEPTION 'undo the later replacement of meter % first', OLD.new_device_id
          USING ERRCODE = 'check_violation', CONSTRAINT = 'meter_replacement_newest_first';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- below the undo: an undo still works after the collector moved a meter to another site
  IF (SELECT count(*) FROM public.device
       WHERE id IN (NEW.old_device_id, NEW.new_device_id) AND site_id <> NEW.site_id) > 0 THEN
    RAISE EXCEPTION 'both meters of a replacement must belong to its site'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'meter_replacement_same_site';
  END IF;
  -- walk forward from the new meter: reaching the old one would close a loop
  v_device := NEW.new_device_id;
  LOOP
    SELECT r.new_device_id INTO v_device FROM app.meter_replacement r
     WHERE r.old_device_id = v_device AND r.undone_at IS NULL AND r.id <> NEW.id;
    EXIT WHEN NOT FOUND;
    -- reaching the new meter again: a loop is stored already (only possible past this trigger), and the walk would
    -- never end
    IF v_device = NEW.old_device_id OR v_device = NEW.new_device_id THEN
      RAISE EXCEPTION 'meter % is already later in this chain', NEW.old_device_id
        USING ERRCODE = 'check_violation', CONSTRAINT = 'meter_replacement_loop';
    END IF;
  END LOOP;
  -- one place holds one chain: links that share a meter are at one node, and a node with links only takes a link
  -- that joins them
  IF EXISTS (
    SELECT 1 FROM app.meter_replacement r
     WHERE r.id <> NEW.id AND r.undone_at IS NULL AND r.site_id = NEW.site_id AND r.node_id <> NEW.node_id
       AND (r.new_device_id = NEW.old_device_id OR r.old_device_id = NEW.new_device_id)
  ) OR (
    EXISTS (SELECT 1 FROM app.meter_replacement r
             WHERE r.id <> NEW.id AND r.undone_at IS NULL AND r.site_id = NEW.site_id AND r.node_id = NEW.node_id)
    AND NOT EXISTS (SELECT 1 FROM app.meter_replacement r
             WHERE r.id <> NEW.id AND r.undone_at IS NULL AND r.site_id = NEW.site_id AND r.node_id = NEW.node_id
               AND (r.new_device_id = NEW.old_device_id OR r.old_device_id = NEW.new_device_id))
  ) THEN
    RAISE EXCEPTION 'one place holds one chain of replacements'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'meter_replacement_one_place';
  END IF;
  IF EXISTS (
    SELECT 1 FROM app.meter_replacement r
     WHERE r.id <> NEW.id AND r.undone_at IS NULL
       AND ((r.new_device_id = NEW.old_device_id AND NEW.old_end_at < r.new_start_at)
         OR (r.old_device_id = NEW.new_device_id AND r.old_end_at < NEW.new_start_at))
  ) THEN
    RAISE EXCEPTION 'a meter cannot be replaced before it took over'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'meter_replacement_chain_order';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER meter_replacement_check
  BEFORE INSERT OR UPDATE ON app.meter_replacement
  FOR EACH ROW EXECUTE FUNCTION app.meter_replacement_check();

-- a saved link is never changed or deleted by the application: it can only be marked as undone
GRANT SELECT, INSERT ON app.meter_replacement TO ems_app_rw;
GRANT UPDATE (undone_at, undone_by) ON app.meter_replacement TO ems_app_rw;
