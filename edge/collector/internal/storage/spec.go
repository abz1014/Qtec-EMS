package storage

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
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
