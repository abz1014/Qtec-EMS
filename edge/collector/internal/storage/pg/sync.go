package pg

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

func jsonText(m map[string]any) (string, error) {
	if m == nil {
		return "{}", nil
	}
	b, err := json.Marshal(m)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// Sync makes the database match spec in a single transaction: it upserts the
// site, upserts devices, disables (never deletes) devices of the site that are
// not in spec, and upserts tags. It is idempotent.
func (s *Store) Sync(ctx context.Context, spec storage.SyncSpec) (err error) {
	if spec.Site.ID == "" {
		return fmt.Errorf("store: sync: empty site id")
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return s.scrub(fmt.Errorf("store: sync: begin: %w", err))
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	tz := spec.Site.Timezone
	if tz == "" {
		tz = "Asia/Karachi"
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO site (id, name, timezone) VALUES ($1, $2, $3)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone`,
		spec.Site.ID, spec.Site.Name, tz); err != nil {
		return s.scrub(fmt.Errorf("store: sync site: %w", err))
	}

	ids := make([]string, 0, len(spec.Devices))
	for _, d := range spec.Devices {
		meta, err := jsonText(d.Meta)
		if err != nil {
			return fmt.Errorf("store: sync device %s meta: %w", d.ID, err)
		}
		if _, err := tx.Exec(ctx, `
INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled, meta)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
ON CONFLICT (id) DO UPDATE SET
  site_id = EXCLUDED.site_id, name = EXCLUDED.name, template = EXCLUDED.template,
  unit_id = EXCLUDED.unit_id, connection = EXCLUDED.connection,
  enabled = EXCLUDED.enabled, meta = EXCLUDED.meta`,
			d.ID, spec.Site.ID, d.Name, d.Template, int16(d.UnitID), d.Connection, d.Enabled, meta); err != nil {
			return s.scrub(fmt.Errorf("store: sync device %s: %w", d.ID, err))
		}
		ids = append(ids, d.ID)
	}
	sort.Strings(ids)
	if _, err := tx.Exec(ctx,
		`UPDATE device SET enabled = false WHERE site_id = $1 AND enabled AND id <> ALL($2::text[])`,
		spec.Site.ID, ids); err != nil {
		return s.scrub(fmt.Errorf("store: sync disable removed devices: %w", err))
	}

	var held []heldCounter
	for _, d := range spec.Devices {
		if len(d.Tags) == 0 {
			continue
		}
		keys := make([]string, len(d.Tags))
		units := make([]string, len(d.Tags))
		counters := make([]bool, len(d.Tags))
		metas := make([]string, len(d.Tags))
		for i, t := range d.Tags {
			keys[i], units[i], counters[i] = t.Key, t.Unit, t.IsCounter
			if metas[i], err = jsonText(t.Meta); err != nil {
				return fmt.Errorf("store: sync tag %s/%s meta: %w", d.ID, t.Key, err)
			}
		}
		h, err := holdChangedCounters(ctx, tx, d)
		if err != nil {
			return s.scrub(fmt.Errorf("store: sync counter units of %s: %w", d.ID, err))
		}
		held = append(held, h...)
		skip := make([]string, len(h))
		for i, c := range h {
			skip[i] = c.key
		}
		if _, err := tx.Exec(ctx, `
INSERT INTO tag (device_id, key, unit, is_counter, meta)
SELECT $1, k, NULLIF(u, ''), c, m::jsonb
FROM unnest($2::text[], $3::text[], $4::boolean[], $5::text[]) AS r(k, u, c, m)
WHERE k <> ALL($6::text[])
ON CONFLICT (device_id, key) DO UPDATE SET
  unit = EXCLUDED.unit, is_counter = EXCLUDED.is_counter, meta = EXCLUDED.meta`,
			d.ID, keys, units, counters, metas, skip); err != nil {
			return s.scrub(fmt.Errorf("store: sync tags of %s: %w", d.ID, err))
		}
	}
	if err := recordRevision(ctx, tx, spec); err != nil {
		return s.scrub(err)
	}
	if err := tx.Commit(ctx); err != nil {
		return s.scrub(fmt.Errorf("store: sync commit: %w", err))
	}
	log := s.log
	if log == nil {
		log = slog.Default()
	}
	for _, c := range held {
		log.Error("counter held: its unit or scale changed and the saved history is not corrected yet; "+
			"no readings of this counter are stored until the unit correction command has run",
			"device", c.device, "tag", c.key, "saved_unit", c.oldUnit, "saved_factor", c.oldFactor,
			"new_unit", c.newUnit, "new_factor", c.newFactor)
	}
	return nil
}

// Tag meta keys of a held counter. While pending_unit is present the counter
// insert skips the tag. The unit correction command rescales the history by
// pending_factor / counter_factor, sets unit = pending_unit and counter_factor
// = pending_factor, and removes both keys.
const (
	pendingUnitMeta   = "pending_unit"
	pendingFactorMeta = "pending_factor"
	// pendingModulusMeta is present only when the template gives rollover_bits;
	// the correction then sets meta.rollover_modulus to it, else removes that.
	pendingModulusMeta = "pending_rollover_modulus"
)

type heldCounter struct {
	device, key, oldUnit, oldFactor, newUnit, newFactor, newModulus string
}

// wantedCounters is what the spec says each counter of d is stored as.
func wantedCounters(d storage.DeviceSpec) map[string]heldCounter {
	want := map[string]heldCounter{}
	for _, t := range d.Tags {
		if t.IsCounter {
			f, _ := t.Meta[registry.CounterFactorMeta].(string)
			if f == "" {
				f = "1"
			}
			mod, _ := t.Meta["rollover_modulus"].(string)
			want[t.Key] = heldCounter{device: d.ID, key: t.Key, newUnit: t.Unit, newFactor: f, newModulus: mod}
		}
	}
	return want
}

// ChangedCounters returns the counters whose database row is in another unit or
// factor than spec reads them in. Right after a Sync these are the held ones.
func (s *Store) ChangedCounters(ctx context.Context, spec storage.SyncSpec) (map[quality.Key]bool, error) {
	want := map[quality.Key]heldCounter{}
	for _, d := range spec.Devices {
		for k, c := range wantedCounters(d) {
			want[quality.Key{Device: d.ID, Tag: k}] = c
		}
	}
	rows, err := s.pool.Query(ctx, `
SELECT device_id, key, COALESCE(unit, ''), COALESCE(meta->>'counter_factor', '1') FROM tag WHERE is_counter`)
	if err != nil {
		return nil, s.scrub(fmt.Errorf("store: changed counters: %w", err))
	}
	defer rows.Close()
	out := map[quality.Key]bool{}
	for rows.Next() {
		var k quality.Key
		var unit, factor string
		if err := rows.Scan(&k.Device, &k.Tag, &unit, &factor); err != nil {
			return nil, s.scrub(fmt.Errorf("store: changed counters scan: %w", err))
		}
		if c, ok := want[k]; ok && (factor != c.newFactor || !sameUnit(unit, c.newUnit)) {
			out[k] = true
		}
	}
	if err := rows.Err(); err != nil {
		return nil, s.scrub(fmt.Errorf("store: changed counters: %w", err))
	}
	return out, nil
}

// holdChangedCounters finds the counters of d whose stored number would change
// meaning (another unit or factor than the database row) although the database
// already holds history for them. It marks each one in tag.meta, leaving unit
// and factor as they are, and records one config_error event when the hold
// starts or its target changes.
func holdChangedCounters(ctx context.Context, tx pgx.Tx, d storage.DeviceSpec) ([]heldCounter, error) {
	want := wantedCounters(d)
	if len(want) == 0 {
		return nil, nil
	}
	// FOR UPDATE: a unit correction (F-5) changes the same rows. The read waits for it
	// and sees the corrected unit, instead of marking the counter held from a stale row.
	// Only rows that differ are looked up in the history.
	rows, err := tx.Query(ctx, `
SELECT id, key, COALESCE(unit, ''), COALESCE(meta->>'counter_factor', '1'),
       COALESCE(meta->>'pending_unit', ''), COALESCE(meta->>'pending_factor', ''),
       COALESCE(meta->>'pending_rollover_modulus', '')
FROM tag WHERE device_id = $1 AND is_counter FOR UPDATE`, d.ID)
	if err != nil {
		return nil, err
	}
	type changed struct {
		id      int32
		pending bool // already marked with the same target
		c       heldCounter
	}
	var diff []changed
	defer rows.Close()
	for rows.Next() {
		var (
			id                                               int32
			key, unit, factor, pendUnit, pendFactor, pendMod string
		)
		if err := rows.Scan(&id, &key, &unit, &factor, &pendUnit, &pendFactor, &pendMod); err != nil {
			return nil, err
		}
		c, ok := want[key]
		if !ok || (factor == c.newFactor && sameUnit(unit, c.newUnit)) {
			continue
		}
		c.oldUnit, c.oldFactor = unit, factor
		diff = append(diff, changed{id, pendUnit == c.newUnit && pendFactor == c.newFactor && pendMod == c.newModulus, c})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var held []heldCounter
	for _, x := range diff {
		var history bool
		if err := tx.QueryRow(ctx, `
SELECT EXISTS(SELECT 1 FROM counter_reading WHERE tag_id = $1 AND value IS NOT NULL)
    OR EXISTS(SELECT 1 FROM energy_1d WHERE tag_id = $1)`, x.id).Scan(&history); err != nil {
			return nil, err
		}
		if !history {
			continue
		}
		c := x.c
		held = append(held, c)
		if x.pending {
			continue
		}
		if _, err := tx.Exec(ctx,
			`UPDATE tag SET meta = (meta - $6::text) || jsonb_build_object($2::text, $3::text, $4::text, $5::text)
			   || jsonb_strip_nulls(jsonb_build_object($6::text, NULLIF($7::text, ''))) WHERE id = $1`,
			x.id, pendingUnitMeta, c.newUnit, pendingFactorMeta, c.newFactor, pendingModulusMeta, c.newModulus); err != nil {
			return nil, err
		}
		ev := model.NewEvent(model.EventConfigError, &d.ID, map[string]any{
			"message": "Meter " + d.ID + ": energy counter " + c.key +
				" is not being saved because its unit or scale changed. An administrator must run the unit correction.",
			"reason": "counter held until the unit correction command has run", "tag": c.key,
			"saved_unit": c.oldUnit, "saved_factor": c.oldFactor, "new_unit": c.newUnit, "new_factor": c.newFactor,
		})
		detail, err := json.Marshal(ev.Detail)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO event (id, time, device_id, kind, detail) VALUES ($1, $2, $3, $4, $5::jsonb)`,
			ev.ID, ev.Time, d.ID, ev.Kind, string(detail)); err != nil {
			return nil, err
		}
	}
	return held, nil
}

// sameUnit reports whether a saved counter unit means the same number as the
// stored unit want: the same text, or another spelling of it with factor 1.
func sameUnit(saved, want string) bool {
	stored, factor, ok := config.CounterUnit(saved)
	return saved == want || (ok && factor == 1 && stored == want)
}

// recordRevision appends a config_revision row when spec's hash differs from
// the site's latest revision (highest id), and, if a previous revision
// existed, a config_changed event. The first revision of a site has no
// event. Reverting to an older config adds a new row (sha256 is not unique).
// The caller's site upsert holds the site row lock, serialising concurrent syncs.
func recordRevision(ctx context.Context, tx pgx.Tx, spec storage.SyncSpec) error {
	canonical, hash, err := storage.SpecHash(spec)
	if err != nil {
		return err
	}
	var prev string
	err = tx.QueryRow(ctx,
		`SELECT sha256 FROM config_revision WHERE site_id = $1 ORDER BY id DESC LIMIT 1`,
		spec.Site.ID).Scan(&prev)
	hadPrev := true
	if errors.Is(err, pgx.ErrNoRows) {
		hadPrev = false
	} else if err != nil {
		return fmt.Errorf("store: sync latest revision: %w", err)
	}
	if hadPrev && prev == hash {
		return nil
	}
	var revID int64
	if err := tx.QueryRow(ctx,
		`INSERT INTO config_revision (site_id, sha256, spec) VALUES ($1, $2, $3::jsonb) RETURNING id`,
		spec.Site.ID, hash, string(canonical)).Scan(&revID); err != nil {
		return fmt.Errorf("store: sync insert revision: %w", err)
	}
	if !hadPrev {
		return nil
	}
	ev := model.NewEvent(model.EventConfigChanged, nil, map[string]any{
		"from": prev, "to": hash, "revision_id": strconv.FormatInt(revID, 10),
	})
	detail, err := json.Marshal(ev.Detail)
	if err != nil {
		return fmt.Errorf("store: sync event detail: %w", err)
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO event (id, time, device_id, kind, detail) VALUES ($1, $2, NULL, $3, $4::jsonb)`,
		ev.ID, ev.Time, ev.Kind, string(detail)); err != nil {
		return fmt.Errorf("store: sync insert event: %w", err)
	}
	return nil
}
