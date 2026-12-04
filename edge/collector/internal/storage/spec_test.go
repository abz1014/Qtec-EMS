package storage

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

func TestSpecFromRegistry(t *testing.T) {
	cfg, err := config.Load("../../config/site.dev.yaml")
	if err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Build(cfg)
	if err != nil {
		t.Fatal(err)
	}
	spec := SpecFromRegistry(cfg, reg)
	if spec.Site.ID != cfg.Site.ID || spec.Site.Timezone != cfg.Site.Timezone {
		t.Fatalf("site %+v", spec.Site)
	}
	if len(spec.Devices) != 4 {
		t.Fatalf("devices = %d, want 4", len(spec.Devices))
	}
	for _, d := range spec.Devices {
		if len(d.Tags) != 44 {
			t.Errorf("%s: %d tags, want 44", d.ID, len(d.Tags))
		}
		if d.Connection == "" || d.Template == "" || d.UnitID == 0 {
			t.Errorf("%s incomplete: %+v", d.ID, d)
		}
		counters := 0
		for _, tg := range d.Tags {
			if tg.IsCounter {
				counters++
			}
		}
		if counters != 7 {
			t.Errorf("%s: %d counters, want 7", d.ID, counters)
		}
	}
}

func TestSpecFromRegistryCarriesRolloverModulus(t *testing.T) {
	dir := t.TempDir()
	tpl := `template: rt
vendor: V
model: M
max_block: 125
blocks:
  - {name: b1, function: 3, start: 100, count: 20, rate: fast}
tags:
  - {key: e32, block: b1, addr: 100, type: uint32, unit: Wh, counter: true, rollover_bits: 32}
  - {key: e64, block: b1, addr: 102, type: int64, unit: Wh, counter: true}
`
	site := `site: {id: s1, name: S, timezone: UTC}
database: {name: n, user: u}
templates_dir: .
connections:
  - {id: c1, type: modbus_tcp, host: 127.0.0.1, port: 502}
devices:
  - {id: d1, name: D, connection: c1, unit_id: 1, template: rt}
`
	if err := os.WriteFile(filepath.Join(dir, "rt.yaml"), []byte(tpl), 0o600); err != nil {
		t.Fatal(err)
	}
	sp := filepath.Join(dir, "site.yaml")
	if err := os.WriteFile(sp, []byte(site), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(sp)
	if err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Build(cfg)
	if err != nil {
		t.Fatal(err)
	}
	spec := SpecFromRegistry(cfg, reg)
	got := map[string]any{}
	for _, tg := range spec.Devices[0].Tags {
		got[tg.Key] = tg.Meta["rollover_modulus"]
	}
	if got["e32"] != "4294967296" {
		t.Errorf("e32 modulus = %v", got["e32"])
	}
	if v, ok := got["e64"]; ok && v != nil {
		t.Errorf("e64 modulus = %v, want absent", v)
	}
}
