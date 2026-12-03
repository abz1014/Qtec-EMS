package main

import (
	"math"
	"testing"
	"time"
)

// newIncomerSim builds units 10..13 with unit 10 as the incomer. profiled
// gives the children (and the ignored incomer shape) time-of-day profiles.
func newIncomerSim(t *testing.T, profiled bool) *Sim {
	t.Helper()
	sim, _ := newTestSim(t, 10, 11, 12, 13)
	if profiled {
		profs := map[uint8]Profile{
			10: {Shape: "site", BaseKW: 80, PeakKW: 140, NoisePct: 2, PFMin: 0.93, PFMax: 0.98},
			11: {Shape: "hvac", BaseKW: 20, PeakKW: 60, NoisePct: 4, PFMin: 0.88, PFMax: 0.95},
			12: {Shape: "production", BaseKW: 30, PeakKW: 90, NoisePct: 3, PFMin: 0.85, PFMax: 0.93},
			13: {Shape: "office-lighting", BaseKW: 5, PeakKW: 25, NoisePct: 4, PFMin: 0.90, PFMax: 0.97},
		}
		if err := sim.SetProfiles(profs, time.UTC); err != nil {
			t.Fatal(err)
		}
	}
	if err := sim.SetIncomer(10); err != nil {
		t.Fatal(err)
	}
	return sim
}

// ratios returns sum(children kW)/incomer kW. all=true counts every child
// (offline children still draw their real load); all=false counts only the
// online ones, which is what a collector sees.
func ratios(sim *Sim, all bool) (ratio, incomer float64) {
	var sum float64
	for _, id := range sim.order {
		m := sim.meters[id]
		if id == sim.incomer || (!all && !m.online) {
			continue
		}
		sum += m.pTotal
	}
	inc := sim.meters[sim.incomer].pTotal
	return sum / inc, inc
}

func checkBand(t *testing.T, sim *Sim, when string) {
	t.Helper()
	r, inc := ratios(sim, true)
	if inc <= 0.5 {
		return
	}
	if r < 0.95 || r > 0.97 {
		t.Fatalf("%s: children/incomer = %.5f, want 0.95..0.97 (incomer %.3f kW)", when, r, inc)
	}
}

func TestIncomerChildrenAlwaysNinetyFiveToNinetySevenPercent(t *testing.T) {
	for _, profiled := range []bool{false, true} {
		sim := newIncomerSim(t, profiled)
		checkBand(t, sim, "start")
		prev := map[uint8]int64{}
		loads := []string{"load 11 55", "load 12 5", "load 13 0", "load 11 auto", "load 12 auto", "load 13 80", "load 13 auto"}
		for i := 0; i < 6*3600; i++ {
			switch {
			case i%900 == 0:
				if _, err := sim.Apply(loads[(i/900)%len(loads)]); err != nil {
					t.Fatal(err)
				}
				checkBand(t, sim, "right after load")
			case i%1800 == 450:
				_, _ = sim.Apply("alloff")
			case i%1800 == 600:
				_, _ = sim.Apply("allon")
			case i%1800 == 900:
				_, _ = sim.Apply("o 12")
			case i%1800 == 1200:
				_, _ = sim.Apply("o 12")
				_, _ = sim.Apply("pf 11 lag")
			case i%1800 == 1500:
				_, _ = sim.Apply("pf 11 auto")
			}
			sim.Tick(time.Second)
			checkBand(t, sim, "tick")
			// Offline children: the incomer still carries them; the online
			// ratio can only be lower, never above 0.97.
			if r, inc := ratios(sim, false); inc > 0.5 && r > 0.97 {
				t.Fatalf("online-children ratio %.5f exceeds 0.97", r)
			}
			for _, id := range sim.order {
				e, _ := sim.EActDel(id)
				if e < prev[id] {
					t.Fatalf("unit %d e_act_del went backwards: %d -> %d", id, prev[id], e)
				}
				prev[id] = e
				if m := sim.meters[id]; m.eReactDel < 0 {
					t.Fatalf("unit %d e_react_del negative", id)
				}
			}
		}
	}
}

func TestIncomerEnergyRatioOverOneHour(t *testing.T) {
	for _, profiled := range []bool{false, true} {
		sim := newIncomerSim(t, profiled)
		start := map[uint8]int64{}
		for _, id := range sim.order {
			start[id], _ = sim.EActDel(id)
		}
		for i := 0; i < 3600; i++ {
			if i == 1200 {
				_, _ = sim.Apply("load 12 70")
			}
			if i == 2400 {
				_, _ = sim.Apply("load 12 auto")
				_, _ = sim.Apply("o 13") // offline child still counts its energy
			}
			sim.Tick(time.Second)
		}
		var kids float64
		for _, id := range sim.order {
			e, _ := sim.EActDel(id)
			if id != sim.incomer {
				kids += float64(e - start[id])
			}
		}
		incE, _ := sim.EActDel(sim.incomer)
		inc := float64(incE - start[sim.incomer])
		if inc < 1000 {
			t.Fatalf("incomer energy %.0f Wh implausibly low", inc)
		}
		if r := kids / inc; r < 0.95 || r > 0.97 {
			t.Fatalf("profiled=%v: hourly energy ratio %.5f, want 0.95..0.97", profiled, r)
		}
	}
}

func TestIncomerLoadRejectedAndOptional(t *testing.T) {
	sim := newIncomerSim(t, false)
	if _, err := sim.Apply("load 10 5"); err == nil {
		t.Fatal("load on the incomer must be rejected")
	}
	if err := sim.SetIncomer(99); err == nil {
		t.Fatal("unsimulated incomer must be rejected")
	}
	plain, _ := newTestSim(t, 10, 11)
	plain.Tick(time.Second)
	if math.Abs(plain.meters[10].pTotal-6) > 0.1 {
		t.Fatalf("without -incomer unit 10 keeps its own load, got %.3f", plain.meters[10].pTotal)
	}
}
