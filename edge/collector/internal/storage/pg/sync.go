package pg

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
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
		if _, err := tx.Exec(ctx, `
INSERT INTO tag (device_id, key, unit, is_counter, meta)
SELECT $1, k, NULLIF(u, ''), c, m::jsonb
FROM unnest($2::text[], $3::text[], $4::boolean[], $5::text[]) AS r(k, u, c, m)
ON CONFLICT (device_id, key) DO UPDATE SET
  unit = EXCLUDED.unit, is_counter = EXCLUDED.is_counter, meta = EXCLUDED.meta`,
			d.ID, keys, units, counters, metas); err != nil {
			return s.scrub(fmt.Errorf("store: sync tags of %s: %w", d.ID, err))
		}
	}
	if err := recordRevision(ctx, tx, spec); err != nil {
		return s.scrub(err)
	}
	if err := tx.Commit(ctx); err != nil {
		return s.scrub(fmt.Errorf("store: sync commit: %w", err))
	}
	return nil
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
