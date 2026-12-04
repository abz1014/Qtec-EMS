package registry

import (
	"strings"
	"testing"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
)

func load(t *testing.T, name string) *config.Config {
	t.Helper()
	cfg, err := config.Load("../../config/" + name)
	if err != nil {
		t.Fatalf("load %s: %v", name, err)
	}
	return cfg
}

func block(t *testing.T, d *Device, name string) *Block {
	t.Helper()
	b := d.blockByName(name)
	if b == nil {
		t.Fatalf("no block %s", name)
	}
	return b
}

func tag(t *testing.T, b *Block, key string) TagRef {
	t.Helper()
	for _, tr := range b.Tags {
		if tr.Key == key {
			return tr
		}
	}
	t.Fatalf("no tag %s in %s", key, b.Name)
	return TagRef{}
}

func TestDev(t *testing.T) {
	r, err := Build(load(t, "site.dev.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Connections) != 1 || len(r.Connections[0].Devices) != 4 {
		t.Fatalf("conns=%d", len(r.Connections))
	}
	for i, d := range r.Connections[0].Devices {
		if d.UnitID != uint8(10+i) {
			t.Errorf("unit %d", d.UnitID)
		}
		basic := block(t, d, "basic")
		if basic.WireStart != 2999 || basic.Count != 112 || basic.Start1 != 3000 || basic.FC != 3 {
			t.Errorf("basic %+v", basic)
		}
		f := tag(t, basic, "freq")
		if f.Offset != 110 || f.Words != 2 {
			t.Errorf("freq %+v", f)
		}
		en := block(t, d, "energy")
		e := tag(t, en, "e_act_del")
		if en.WireStart != 3203 || e.Offset != 0 || e.Words != 4 || !e.Counter {
			t.Errorf("energy %+v %+v", en, e)
		}
		dm := block(t, d, "demand")
		if dm.WireStart != 3763 || dm.Count != 8 {
			t.Errorf("demand %+v", dm)
		}
		if pf := tag(t, basic, "pf_total"); pf.LeadTag != "pf_total_lead" {
			t.Errorf("pf %+v", pf)
		}
		tags := r.AllTags(d.ID)
		if len(tags) != 35 {
			t.Fatalf("tags=%d", len(tags))
		}
		seen := map[string]bool{}
		for _, ti := range tags {
			if seen[ti.Key] {
				t.Errorf("dup %s", ti.Key)
			}
			seen[ti.Key] = true
			if ti.Key == "pf_total_lead" && (!ti.Derived || ti.Unit != "" || ti.IsCounter) {
				t.Errorf("lead %+v", ti)
			}
			if ti.Key == "e_act_del" && (ti.Derived || !ti.IsCounter || ti.Meta["register"] != 3204 || ti.Meta["block"] != "energy") {
				t.Errorf("e_act_del %+v", ti)
			}
		}
		if !seen["pf_total_lead"] {
			t.Error("no lead tag")
		}
	}
	if r.AllTags("nope") != nil {
		t.Error("unknown device should give nil")
	}
}

func TestDirect(t *testing.T) {
	r, err := Build(load(t, "site.direct.example.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Connections) != 4 {
		t.Fatalf("conns=%d", len(r.Connections))
	}
	for _, c := range r.Connections {
		if len(c.Devices) != 1 {
			t.Errorf("%s devices=%d", c.Config.ID, len(c.Devices))
		}
	}
}

func TestDisabledExcluded(t *testing.T) {
	cfg := load(t, "site.dev.yaml")
	cfg.Devices[1].Enabled = false
	r, err := Build(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(r.Connections[0].Devices); n != 3 {
		t.Fatalf("polled=%d", n)
	}
	for _, d := range r.Connections[0].Devices {
		if d.ID == cfg.Devices[1].ID {
			t.Error("disabled device polled")
		}
	}
	all := r.AllDevices()
	if len(all) != 4 || all[1].ID != cfg.Devices[1].ID || all[1].Enabled {
		t.Errorf("all=%v", len(all))
	}
	if len(r.AllTags(all[1].ID)) != 35 {
		t.Error("disabled device should still sync tags")
	}

	for i := range cfg.Devices {
		cfg.Devices[i].Enabled = false
	}
	r, _ = Build(cfg)
	if len(r.Connections) != 0 || len(r.AllDevices()) != 4 {
		t.Error("all disabled")
	}
}

func TestZeroBased(t *testing.T) {
	cfg := load(t, "site.dev.yaml")
	tpl := *cfg.Templates["schneider_pm5500"]
	tpl.Addressing = config.ZeroBased
	cfg.Templates = map[string]*config.Template{"schneider_pm5500": &tpl}
	r, err := Build(cfg)
	if err != nil {
		t.Fatal(err)
	}
	b := block(t, r.AllDevices()[0], "basic")
	if b.WireStart != b.Start1 || b.WireStart != 3000 {
		t.Errorf("%+v", b)
	}
}

func TestValidation(t *testing.T) {
	cfg := load(t, "site.dev.yaml")
	tpl := *cfg.Templates["schneider_pm5500"]
	tpl.Blocks = append([]config.Block(nil), tpl.Blocks...)
	tpl.Blocks[0].Start = 0
	cfg.Templates = map[string]*config.Template{"schneider_pm5500": &tpl}
	if _, err := Build(cfg); err == nil || !strings.Contains(err.Error(), "underflow") {
		t.Errorf("want underflow, got %v", err)
	}

	cfg = load(t, "site.dev.yaml")
	cfg.Devices[0].UnitID = 300
	if _, err := Build(cfg); err == nil || !strings.Contains(err.Error(), "uint8") {
		t.Errorf("want uint8, got %v", err)
	}
}

func TestRolloverModulusMeta(t *testing.T) {
	two := func(n int) *int { return &n }
	mk := func(bits *int) *Registry {
		tpl := &config.Template{Tags: []config.Tag{{Key: "e", Block: "b", Type: "int32", Counter: true, RolloverBits: bits}}}
		d := &Device{ID: "d1", Template: tpl}
		return &Registry{byID: map[string]*Device{"d1": d}}
	}
	cases := []struct {
		bits *int
		want string
	}{{two(16), "65536"}, {two(32), "4294967296"}, {two(64), "18446744073709551616"}, {nil, ""}}
	for _, c := range cases {
		m := mk(c.bits).AllTags("d1")[0].Meta
		got, ok := m["rollover_modulus"]
		if c.want == "" {
			if ok {
				t.Errorf("unset bits: modulus present: %v", got)
			}
			continue
		}
		if got != c.want {
			t.Errorf("modulus = %v, want %s", got, c.want)
		}
	}
}
