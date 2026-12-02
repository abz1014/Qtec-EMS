package main

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

var (
	rdMu    sync.Mutex
	readers = map[*simserver.Server]driver.Reader{}
)

var pkt = time.FixedZone("PKT", 5*3600)

func profSim(t *testing.T, profs map[uint8]Profile, units ...uint8) (*Sim, *simserver.Server) {
	t.Helper()
	sim, srv := newTestSim(t, units...)
	sim.clock = time.Date(2026, 6, 1, 0, 0, 0, 0, pkt)
	if err := sim.SetProfiles(profs, pkt); err != nil {
		t.Fatal(err)
	}
	return sim, srv
}

func TestShapesDayCurve(t *testing.T) {
	cases := []struct {
		shape    string
		hi, lo   float64 // hour of high and low load
		min, max float64 // expected range for hi/lo factors
	}{
		{"office", 11, 3, 0.9, 0.2},
		{"hvac", 15.5, 3, 0.95, 0.3},
		{"production", 9, 2, 0.95, 0.6},
		{"lighting", 21, 12, 0.95, 0.05},
		{"office-lighting", 11, 3, 0.9, 0.5},
	}
	for _, c := range cases {
		hi, lo := ShapeValue(c.shape, c.hi), ShapeValue(c.shape, c.lo)
		if hi < c.min || lo > c.max || hi <= lo {
			t.Errorf("%s: hi(%.1fh)=%.2f lo(%.1fh)=%.2f", c.shape, c.hi, hi, c.lo, lo)
		}
		for h := 0.0; h < 24; h += 0.05 {
			v := ShapeValue(c.shape, h)
			if v < 0 || v > 1.0001 {
				t.Fatalf("%s at %.2fh = %.3f outside 0..1", c.shape, h, v)
			}
		}
	}
	// office peak window 09-18, smooth (no jump bigger than 0.02 per 3 min)
	if ShapeValue("office", 8) >= ShapeValue("office", 10) || ShapeValue("office", 19.9) > 0.2 {
		t.Error("office should ramp up in the morning and be low after 20:00")
	}
	// production: day shift above night shift, no big jumps
	if ShapeValue("production", 10.2) <= ShapeValue("production", 23.5) {
		t.Error("production day shift must exceed night shift")
	}
	for _, s := range shapeNames {
		prev := ShapeValue(s, 0)
		for h := 0.01; h < 24; h += 0.01 {
			v := ShapeValue(s, h)
			if math.Abs(v-prev) > 0.05 {
				t.Fatalf("%s jumps %.3f at %.2fh", s, v-prev, h)
			}
			prev = v
		}
	}
	// lighting is continuous across midnight
	if math.Abs(ShapeValue("lighting", 23.999)-ShapeValue("lighting", 0)) > 0.02 {
		t.Error("lighting discontinuous at midnight")
	}
}

func TestProfileFollowsTimeOfDay(t *testing.T) {
	sim, _ := profSim(t, map[uint8]Profile{
		11: {Shape: "office", BaseKW: 10, PeakKW: 50, PFMin: 0.95, PFMax: 0.95},
	}, 11)
	m := sim.meters[11]
	at := func(h int) float64 {
		sim.clock = time.Date(2026, 6, 1, h, 0, 0, 0, pkt)
		sim.Tick(time.Second)
		return m.pTotal
	}
	if night, day := at(3), at(11); night > 15 || day < 45 {
		t.Fatalf("night %.1f kW, day %.1f kW", night, day)
	}
}

func TestPhysicalConsistency(t *testing.T) {
	sim, srv := profSim(t, map[uint8]Profile{
		10: {Shape: "site", BaseKW: 80, PeakKW: 140, NoisePct: 3, PFMin: 0.9, PFMax: 0.98},
		11: {Shape: "hvac", BaseKW: 20, PeakKW: 60, NoisePct: 5},
	}, 10, 11)
	f := func(u uint8, reg uint16) float64 { return regF(t, srv, u, reg) }
	for i := 0; i < 300; i++ {
		sim.Tick(5 * time.Minute)
		for _, u := range []uint8{10, 11} {
			p, q, s, pf := f(u, regPTotal), f(u, regQTotal), f(u, regSTotal), f(u, regPF)
			vll, vln, iavg, hz := f(u, regVLLAvg), f(u, regVLNAvg), f(u, regIAvg), f(u, regHz)
			if got := sqrt3 * vll * iavg * pf / 1000; math.Abs(got-p) > 0.01*p+0.01 {
				t.Fatalf("unit %d: sqrt3*V*I*PF=%.3f P=%.3f", u, got, p)
			}
			if math.Abs(s*s-(p*p+q*q)) > 0.001*s*s+1e-3 {
				t.Fatalf("unit %d: S^2=%.3f P^2+Q^2=%.3f", u, s*s, p*p+q*q)
			}
			if sum := f(u, regPA) + f(u, regPB) + f(u, regPC); math.Abs(sum-p) > 0.001*p+0.001 {
				t.Fatalf("unit %d: phase P sum %.3f != %.3f", u, sum, p)
			}
			if vln < 222 || vln > 238 || math.Abs(vll/vln-sqrt3) > 0.01 {
				t.Fatalf("unit %d: vln=%.2f vll=%.2f", u, vln, vll)
			}
			if math.Abs(hz-50) > 0.05 {
				t.Fatalf("unit %d: hz=%.4f", u, hz)
			}
			if pf < 0.89 || pf > 1 {
				t.Fatalf("unit %d: pf=%.3f", u, pf)
			}
		}
	}
}

func TestDemandRegistersConsistent(t *testing.T) {
	sim, srv := profSim(t, map[uint8]Profile{
		12: {Shape: "production", BaseKW: 30, PeakKW: 90, NoisePct: 4},
	}, 12)
	maxDmd := 0.0
	for i := 0; i < 24*60; i++ { // one day, 1 min ticks
		sim.Tick(time.Minute)
		pres, peak := regF(t, srv, 12, regPDmdPresent), regF(t, srv, 12, regPDmdPeak)
		if pres > peak+1e-3 {
			t.Fatalf("present demand %.3f above peak %.3f", pres, peak)
		}
		if peak < maxDmd-1e-3 {
			t.Fatalf("peak demand decreased %.3f -> %.3f", maxDmd, peak)
		}
		maxDmd = peak
	}
	if maxDmd < 30 || maxDmd > 100 {
		t.Fatalf("peak demand %.1f outside the profile range", maxDmd)
	}
}

func TestCountersMonotonicAndIntegrateActualPower(t *testing.T) {
	sim, _ := profSim(t, map[uint8]Profile{
		13: {Shape: "lighting", BaseKW: 5, PeakKW: 25, NoisePct: 5},
	}, 13)
	m := sim.meters[13]
	prevA, prevR := m.eActDel, m.eReactDel
	start := float64(prevA) + m.remActDel
	var kwh float64
	for i := 0; i < 24*3600/10; i++ {
		sim.Tick(10 * time.Second)
		kwh += m.pTotal * 10.0 / 3600
		if m.eActDel < prevA || m.eReactDel < prevR {
			t.Fatal("counter went backwards")
		}
		prevA, prevR = m.eActDel, m.eReactDel
	}
	gotWh := float64(m.eActDel) + m.remActDel - start
	if math.Abs(gotWh-kwh*1000) > 1 {
		t.Fatalf("integrated %.2f Wh, power integral %.2f Wh", gotWh, kwh*1000)
	}
	if kwh < 5*24 || kwh > 25*24 {
		t.Fatalf("daily energy %.1f kWh outside profile range", kwh)
	}
}

func TestNoiseIsSmooth(t *testing.T) {
	sim, _ := profSim(t, map[uint8]Profile{
		10: {Shape: "flat", BaseKW: 100, NoisePct: 2},
	}, 10)
	m := sim.meters[10]
	prev, minP, maxP := 100.0, 1e9, 0.0
	for i := 0; i < 5000; i++ {
		sim.Tick(time.Second)
		if math.Abs(m.pTotal-prev) > 1 { // 1 % of the load in one second
			t.Fatalf("noise step %.3f kW in 1 s", m.pTotal-prev)
		}
		prev = m.pTotal
		minP, maxP = math.Min(minP, prev), math.Max(maxP, prev)
	}
	if maxP-minP < 0.5 || maxP > 108 || minP < 92 {
		t.Fatalf("noise range %.2f..%.2f", minP, maxP)
	}
}

func TestLoadOverrideCommands(t *testing.T) {
	sim, srv := profSim(t, map[uint8]Profile{
		11: {Shape: "flat", BaseKW: 20, PeakKW: 20},
	}, 10, 11)
	sim.Variation = 0
	if _, err := sim.Apply("load 11 55.5"); err != nil {
		t.Fatal(err)
	}
	sim.Tick(time.Second)
	if p := regF(t, srv, 11, regPTotal); math.Abs(p-55.5) > 0.5 {
		t.Fatalf("profiled override: p=%.2f", p)
	}
	if res, _ := sim.Apply("s"); !strings.Contains(res.Msg, "load=override(55.500 kW)") {
		t.Fatalf("status: %s", res.Msg)
	}
	if _, err := sim.Apply("load 11 auto"); err != nil {
		t.Fatal(err)
	}
	sim.Tick(time.Second)
	if p := regF(t, srv, 11, regPTotal); math.Abs(p-20) > 0.5 {
		t.Fatalf("after auto: p=%.2f", p)
	}
	// unit without a profile: override replaces the fixed 6 kW
	if _, err := sim.Apply("load 10 12"); err != nil {
		t.Fatal(err)
	}
	sim.Tick(time.Second)
	if p := regF(t, srv, 10, regPTotal); math.Abs(p-12) > 0.01 {
		t.Fatalf("unprofiled override: p=%.3f", p)
	}
	if _, err := sim.Apply("load 10 auto"); err != nil {
		t.Fatal(err)
	}
	sim.Tick(time.Second)
	if p := regF(t, srv, 10, regPTotal); math.Abs(p-6) > 0.1 {
		t.Fatalf("unprofiled auto: p=%.3f", p)
	}
	for _, bad := range []string{"load", "load 11", "load 99 5", "load x 5", "load 11 -3", "load 11 abc", "load 11 NaN", "load 11 1e9", "load 11 1 2"} {
		if _, err := sim.Apply(bad); err == nil {
			t.Errorf("Apply(%q) should fail", bad)
		}
	}
	if r, _ := ControlReply(sim, "load 11 30"); !strings.HasPrefix(r, "ok ") {
		t.Fatalf("control reply %q", r)
	}
	if r, _ := ControlReply(sim, "load 11 x"); !strings.HasPrefix(r, "err ") {
		t.Fatalf("control reply %q", r)
	}
}

func TestParseProfilesFlag(t *testing.T) {
	got, err := ParseProfilesFlag("10=site:80-140:2:0.92-0.98, 11=hvac:20-60,13=flat:7")
	if err != nil {
		t.Fatal(err)
	}
	if p := got[10]; p.Shape != "site" || p.BaseKW != 80 || p.PeakKW != 140 || p.NoisePct != 2 || p.PFMin != 0.92 || p.PFMax != 0.98 {
		t.Fatalf("unit 10: %+v", p)
	}
	if p := got[11]; p.PFMin != 0.92 || p.PFMax != 0.97 {
		t.Fatalf("default pf: %+v", p)
	}
	if p := got[13]; p.BaseKW != 7 || p.PeakKW != 7 {
		t.Fatalf("single value: %+v", p)
	}
	for _, bad := range []string{"10", "x=flat:1", "10=bogus:1-2", "10=flat:5-1", "10=flat", "10=flat:1-2:99", "10=office:1-2:1:0.3-0.9", "300=flat:1"} {
		if _, err := ParseProfilesFlag(bad); err == nil {
			t.Errorf("%q should fail", bad)
		}
	}
	if m, err := ParseProfilesFlag(""); err != nil || len(m) != 0 {
		t.Fatalf("empty: %v %v", m, err)
	}
}

func TestProfileFileYAMLAndJSON(t *testing.T) {
	dir := t.TempDir()
	y := filepath.Join(dir, "p.yaml")
	_ = os.WriteFile(y, []byte("10:\n  shape: office\n  base_kw: 5\n  peak_kw: 25\n"), 0o644)
	j := filepath.Join(dir, "p.json")
	_ = os.WriteFile(j, []byte(`{"11": {"shape":"hvac","base_kw":20,"peak_kw":60,"noise_pct":3}}`), 0o644)
	for path, unit := range map[string]uint8{y: 10, j: 11} {
		m, err := LoadProfileFile(path)
		if err != nil || m[unit].PeakKW == 0 {
			t.Fatalf("%s: %v %+v", path, err, m)
		}
	}
	bad := filepath.Join(dir, "bad.yaml")
	_ = os.WriteFile(bad, []byte("10:\n  shape: nope\n"), 0o644)
	if _, err := LoadProfileFile(bad); err == nil {
		t.Fatal("bad shape must fail")
	}
	if _, err := LoadProfileFile(filepath.Join(dir, "missing")); err == nil {
		t.Fatal("missing file must fail")
	}
}

func TestSetProfilesUnknownUnitAndDefaultUnchanged(t *testing.T) {
	sim, _ := newTestSim(t, 10)
	if err := sim.SetProfiles(map[uint8]Profile{99: {Shape: "flat", BaseKW: 1, PeakKW: 1, PFMin: .9, PFMax: .9}}, pkt); err == nil {
		t.Fatal("profile for a unit that is not simulated must fail")
	}
	if sim.meters[10].prof != nil {
		t.Fatal("default meter must have no profile")
	}
}

func TestStatePersistsProfiledCounters(t *testing.T) {
	sim, _ := profSim(t, map[uint8]Profile{10: {Shape: "flat", BaseKW: 36, PeakKW: 36}}, 10)
	sim.Tick(time.Hour)
	path := filepath.Join(t.TempDir(), "s.json")
	if err := sim.SaveState(path); err != nil {
		t.Fatal(err)
	}
	want, _ := sim.EActDel(10)
	sim2, _ := profSim(t, map[uint8]Profile{10: {Shape: "flat", BaseKW: 36, PeakKW: 36}}, 10)
	if ok, err := sim2.LoadState(path); !ok || err != nil {
		t.Fatal(ok, err)
	}
	if got, _ := sim2.EActDel(10); got != want {
		t.Fatalf("restored %d want %d", got, want)
	}
}

// regF reads a float32 PM5500 register through the Modbus server.
func regF(t *testing.T, srv *simserver.Server, unit uint8, reg uint16) float64 {
	t.Helper()
	rdMu.Lock()
	rd := readers[srv]
	if rd == nil {
		rd = newReader(t, srv, 2*time.Second)
		readers[srv] = rd
	}
	rdMu.Unlock()
	w, err := rd.ReadRegisters(context.Background(), unit, driver.FCReadHoldingRegisters, reg-1, 2)
	if err != nil {
		t.Fatal(err)
	}
	return float64(math.Float32frombits(uint32(w[0])<<16 | uint32(w[1])))
}
