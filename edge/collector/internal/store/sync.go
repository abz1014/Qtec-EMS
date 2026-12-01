package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// SiteSpec is the site row.
type SiteSpec struct {
	ID, Name, Timezone string
}

// TagSpec is one tag row (unique per device by Key).
type TagSpec struct {
	Key       string
	Unit      string // empty stores NULL
	IsCounter bool
	Meta      map[string]any
}

// DeviceSpec is one device row with its tags.
type DeviceSpec struct {
	ID         string
	Name       string
	Template   string
	UnitID     int
	Connection string
	Enabled    bool
	Meta       map[string]any
	Tags       []TagSpec
}

// SyncSpec is the desired database configuration derived from site.yaml.
type SyncSpec struct {
	Site    SiteSpec
	Devices []DeviceSpec
}

// SpecFromRegistry derives the sync spec from the loaded config and registry.
// Every configured device is included (disabled ones with Enabled=false) so
// history keeps its tag rows.
func SpecFromRegistry(cfg *config.Config, reg *registry.Registry) SyncSpec {
	spec := SyncSpec{Site: SiteSpec{ID: cfg.Site.ID, Name: cfg.Site.Name, Timezone: cfg.Site.Timezone}}
	byID := make(map[string]config.Device, len(cfg.Devices))
	for _, d := range cfg.Devices {
		byID[d.ID] = d
	}
	for _, d := range reg.AllDevices() {
		cd := byID[d.ID]
		ds := DeviceSpec{
			ID: d.ID, Name: d.Name, Template: cd.Template, UnitID: int(d.UnitID),
			Connection: cd.Connection, Enabled: d.Enabled,
		}
		if len(cd.Meta) > 0 {
			ds.Meta = make(map[string]any, len(cd.Meta))
			for k, v := range cd.Meta {
				ds.Meta[k] = v
			}
		}
		for _, ti := range reg.AllTags(d.ID) {
			ds.Tags = append(ds.Tags, TagSpec{Key: ti.Key, Unit: ti.Unit, IsCounter: ti.IsCounter, Meta: ti.Meta})
		}
		spec.Devices = append(spec.Devices, ds)
	}
	return spec
}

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
func (s *Store) Sync(ctx context.Context, spec SyncSpec) (err error) {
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

// canonicalSpec returns a copy of spec with devices sorted by id, tags sorted
// by key and nil maps normalised to empty ones, so its JSON encoding (struct
// field order is fixed, map keys are sorted by encoding/json) is deterministic.
func canonicalSpec(spec SyncSpec) SyncSpec {
	out := SyncSpec{Site: spec.Site, Devices: make([]DeviceSpec, len(spec.Devices))}
	for i, d := range spec.Devices {
		d.Tags = append([]TagSpec{}, d.Tags...)
		for j := range d.Tags {
			if d.Tags[j].Meta == nil {
				d.Tags[j].Meta = map[string]any{}
			}
		}
		sort.Slice(d.Tags, func(a, b int) bool { return d.Tags[a].Key < d.Tags[b].Key })
		if d.Meta == nil {
			d.Meta = map[string]any{}
		}
		out.Devices[i] = d
	}
	sort.Slice(out.Devices, func(a, b int) bool { return out.Devices[a].ID < out.Devices[b].ID })
	return out
}

// SpecHash returns the canonical JSON of spec and its hex sha256. The hash is
// independent of device and tag order in the input.
func SpecHash(spec SyncSpec) (canonical []byte, hash string, err error) {
	canonical, err = json.Marshal(canonicalSpec(spec))
	if err != nil {
		return nil, "", fmt.Errorf("store: canonical spec: %w", err)
	}
	sum := sha256.Sum256(canonical)
	return canonical, hex.EncodeToString(sum[:]), nil
}

// recordRevision appends a config_revision row when spec's hash differs from
// the site's latest revision (highest id), and, if a previous revision
// existed, a config_changed event. The first revision of a site has no
// event. Reverting to an older config adds a new row (sha256 is not unique).
// The caller's site upsert holds the site row lock, serialising concurrent syncs.
func recordRevision(ctx context.Context, tx pgx.Tx, spec SyncSpec) error {
	canonical, hash, err := SpecHash(spec)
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
