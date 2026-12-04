package main

import (
	"bytes"
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

func newTestSim(t *testing.T, units ...uint8) (*Sim, *simserver.Server) {
	t.Helper()
	srv, err := simserver.Start("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(srv.Stop)
	return NewSim(srv, units), srv
}

func TestTickEnergyExactOverOneHour(t *testing.T) {
	sim, _ := newTestSim(t, 10)
	sim.Variation = 0
	sim.meters[10].pKW = 6
	sim.meters[10].eActDel = 0
	for i := 0; i < 3600; i++ {
		sim.Tick(time.Second)
	}
	got, _ := sim.EActDel(10)
	if got != 6000 && got != 5999 { // float rounding may leave 1 Wh in the remainder
		t.Fatalf("e_act_del = %d, want 6000", got)
	}
	// remainder is kept, never lost: total (int + rem) is exact
	m := sim.meters[10]
	if total := float64(m.eActDel) + m.remActDel; total < 5999.999 || total > 6000.001 {
		t.Fatalf("total energy %.4f, want 6000", total)
	}
}

func TestTickSingleHourStep(t *testing.T) {
	sim, _ := newTestSim(t, 10)
	sim.Variation = 0
	sim.meters[10].pKW = 6
	before, _ := sim.EActDel(10)
	sim.Tick(time.Hour)
	after, _ := sim.EActDel(10)
	if after-before != 6000 {
		t.Fatalf("delta = %d, want 6000", after-before)
	}
}

func TestVariationKeepsValuesPlausible(t *testing.T) {
	sim, _ := newTestSim(t, 10)
	for i := 0; i < 200; i++ {
		sim.Tick(time.Second)
		p := sim.meters[10].pTotal
		if p < 6*(1-0.0051) || p > 6*(1+0.0051) {
			t.Fatalf("p_total %.4f outside +-0.5%%", p)
		}
	}
}

func TestResetZeroesCounters(t *testing.T) {
	sim, srv := newTestSim(t, 10, 12)
	sim.Tick(time.Hour)
	if _, err := sim.Apply("r 12"); err != nil {
		t.Fatal(err)
	}
	if v, _ := sim.EActDel(12); v != 0 {
		t.Fatalf("unit 12 e_act_del = %d, want 0", v)
	}
	if v, _ := sim.EActDel(10); v == 0 {
		t.Fatal("unit 10 must be unaffected")
	}
	_ = srv
}

func TestOfflineToggleSetsSilent(t *testing.T) {
	sim, srv := newTestSim(t, 11)
	srv.SetSilentDuration(300 * time.Millisecond)
	rd := newReader(t, srv, 100*time.Millisecond)
	if _, err := rd.ReadRegisters(context.Background(), 11, driver.FCReadHoldingRegisters, 3203, 4); err != nil {
		t.Fatalf("online read: %v", err)
	}
	if _, err := sim.Apply("o 11"); err != nil {
		t.Fatal(err)
	}
	if sim.Online(11) {
		t.Fatal("unit should be offline")
	}
	if _, err := rd.ReadRegisters(context.Background(), 11, driver.FCReadHoldingRegisters, 3203, 4); err == nil {
		t.Fatal("offline unit must not answer")
	}
	if _, err := sim.Apply("o 11"); err != nil {
		t.Fatal(err)
	}
	if !sim.Online(11) {
		t.Fatal("unit should be online again")
	}
}

func TestApplyErrorsAndStatus(t *testing.T) {
	sim, _ := newTestSim(t, 10, 11)
	for _, c := range []string{"", "x", "o", "o abc", "o 99", "r 99"} {
		if _, err := sim.Apply(c); err == nil {
			t.Errorf("Apply(%q) should fail", c)
		}
	}
	res, err := sim.Apply("s")
	if err != nil || !strings.Contains(res.Msg, "unit 10 online") || !strings.Contains(res.Msg, "e_act_del=") {
		t.Fatalf("status = %q, %v", res.Msg, err)
	}
	if res, _ := sim.Apply("q"); !res.Quit {
		t.Fatal("q must quit")
	}
}

func newReader(t *testing.T, srv *simserver.Server, timeout time.Duration) driver.Reader {
	t.Helper()
	host, port := splitAddr(t, srv.Addr())
	rd, err := driver.New(driver.Options{Type: "modbus_tcp", Host: host, Port: port, Timeout: timeout})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = rd.Close() })
	return rd
}

func splitAddr(t *testing.T, addr string) (string, int) {
	t.Helper()
	i := strings.LastIndex(addr, ":")
	var p int
	for _, c := range addr[i+1:] {
		p = p*10 + int(c-'0')
	}
	return addr[:i], p
}

func readEAct(t *testing.T, rd driver.Reader, unit uint8) int64 {
	t.Helper()
	w, err := rd.ReadRegisters(context.Background(), unit, driver.FCReadHoldingRegisters, 3203, 4)
	if err != nil {
		t.Fatal(err)
	}
	return int64(uint64(w[0])<<48 | uint64(w[1])<<32 | uint64(w[2])<<16 | uint64(w[3]))
}

func TestIntegrationCountersIncreaseOverModbus(t *testing.T) {
	sim, srv := newTestSim(t, 10, 11)
	rd := newReader(t, srv, 2*time.Second)
	v0 := readEAct(t, rd, 10)
	sim.Tick(2 * time.Second)
	v1 := readEAct(t, rd, 10)
	sim.Tick(2 * time.Second)
	v2 := readEAct(t, rd, 10)
	if v1 <= v0 || v2 <= v1 {
		t.Fatalf("counters not increasing: %d %d %d", v0, v1, v2)
	}
	if readEAct(t, rd, 10) == readEAct(t, rd, 11) {
		t.Fatal("meters should differ")
	}
	_, _ = sim.Apply("r 10")
	if got := readEAct(t, rd, 10); got != 0 {
		t.Fatalf("after reset read %d", got)
	}
	if srv.WriteAttempts() != 0 {
		t.Fatal("write attempts")
	}
}

func TestRunRejectsNonLoopback(t *testing.T) {
	for _, a := range []string{"0.0.0.0:5020", "192.168.1.5:5020", ":5020", "example.com:5020", "[::]:5020"} {
		err := run(context.Background(), []string{"-listen", a}, strings.NewReader(""), &bytes.Buffer{})
		if err == nil || !strings.Contains(err.Error(), "loopback") && !strings.Contains(err.Error(), "bad") {
			t.Errorf("-listen %s: err = %v, want rejection", a, err)
		}
	}
	for _, a := range []string{"127.0.0.1:0", "localhost:0", "[::1]:0"} {
		if err := validateListen(a); err != nil {
			t.Errorf("%s: %v", a, err)
		}
	}
}

func TestParseUnits(t *testing.T) {
	u, err := parseUnits("10, 11,11,13")
	if err != nil || len(u) != 3 {
		t.Fatalf("%v %v", u, err)
	}
	for _, bad := range []string{"", "0", "248", "a"} {
		if _, err := parseUnits(bad); err == nil {
			t.Errorf("%q should fail", bad)
		}
	}
}

func TestRunQuitCommand(t *testing.T) {
	var out bytes.Buffer
	err := run(context.Background(), []string{"-listen", "127.0.0.1:0", "-units", "10", "-tick", "50ms"},
		strings.NewReader("s\nr 10\nbogus\nq\n"), &out)
	if err != nil {
		t.Fatal(err)
	}
	s := out.String()
	for _, want := range []string{"listening", `command "s"`, "reset to 0", "error", "quit requested"} {
		if !strings.Contains(s, want) {
			t.Errorf("output missing %q:\n%s", want, s)
		}
	}
}

func TestThdAndApparentEnergyServed(t *testing.T) {
	sim, srv := newTestSim(t, 10, 11, 12)
	for i := 0; i < 900; i++ { // 15 simulated minutes
		sim.Tick(time.Second)
		for _, u := range []uint8{10, 11, 12} {
			if i%37 != 0 {
				continue
			}
			for _, reg := range []uint16{regThdIA, regThdIB, regThdIC, regThdIN} {
				if v := regF(t, srv, u, reg); v < 1 || v > 25 {
					t.Fatalf("unit %d reg %d: I-THD %.2f outside 1..25 %%", u, reg, v)
				}
			}
			for _, reg := range []uint16{regThdVAB, regThdVBC, regThdVCA, regThdVLL, regThdVAN, regThdVBN, regThdVCN, regThdVLN} {
				if v := regF(t, srv, u, reg); v < 1.5 || v > 4 {
					t.Fatalf("unit %d reg %d: V-THD %.2f outside 1.5..4 %%", u, reg, v)
				}
			}
		}
	}
	// the phases differ, so the three values are not identical
	if a, b := regF(t, srv, 10, regThdIA), regF(t, srv, 10, regThdIB); a == b {
		t.Fatalf("I-THD phases identical: %v", a)
	}
	// apparent energy counts up at hypot(P,Q) and is served as INT64 VAh
	rd := newReader(t, srv, 2*time.Second)
	w, err := rd.ReadRegisters(context.Background(), 10, driver.FCReadHoldingRegisters, regEAppDel-1, 4)
	if err != nil {
		t.Fatal(err)
	}
	got := int64(uint64(w[0])<<48 | uint64(w[1])<<32 | uint64(w[2])<<16 | uint64(w[3]))
	if got != sim.meters[10].eAppDel || got <= 1500000 {
		t.Fatalf("e_app_del served %d, state %d", got, sim.meters[10].eAppDel)
	}
	// received, delivered+received and delivered-received are consistent
	rec, sum, net := readI64(t, rd, 10, regEAppRec), readI64(t, rd, 10, regEAppSum), readI64(t, rd, 10, regEAppNet)
	if sum != got+rec || net != got-rec {
		t.Fatalf("kVAh del %d rec %d sum %d net %d inconsistent", got, rec, sum, net)
	}
	// apparent energy never below active energy (S >= P)
	if act := readI64(t, rd, 10, regEActDel); got < act {
		t.Fatalf("e_app_del %d below e_act_del %d", got, act)
	}
	// unmapped gaps in the THD block stay zero (21336, 21354)
	if v := regF(t, srv, 10, 21336); v != 0 {
		t.Fatalf("gap register 21336 served %v", v)
	}
}

func readI64(t *testing.T, rd driver.Reader, unit uint8, reg uint16) int64 {
	t.Helper()
	w, err := rd.ReadRegisters(context.Background(), unit, driver.FCReadHoldingRegisters, reg-1, 4)
	if err != nil {
		t.Fatal(err)
	}
	return int64(uint64(w[0])<<48 | uint64(w[1])<<32 | uint64(w[2])<<16 | uint64(w[3]))
}

func TestStateKeepsZeroAppEnergyAndLoadsOldFiles(t *testing.T) {
	sim, _ := newTestSim(t, 10)
	sim.meters[10].eAppDel, sim.meters[10].remAppDel = 0, 0
	path := t.TempDir() + "/state.json"
	if err := sim.SaveState(path); err != nil {
		t.Fatal(err)
	}
	sim2, _ := newTestSim(t, 10)
	if ok, err := sim2.LoadState(path); err != nil || !ok {
		t.Fatalf("load: %v %v", ok, err)
	}
	if got := sim2.meters[10].eAppDel; got != 0 {
		t.Fatalf("reset-to-0 e_app_del re-seeded to %d", got)
	}
	// an old file without e_app_del keeps the seeded value
	old := `{"saved":"2026-01-01T00:00:00Z","meters":{"10":{"e_act_del":5}}}`
	if err := os.WriteFile(path, []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	sim3, _ := newTestSim(t, 10)
	seeded := sim3.meters[10].eAppDel
	if ok, err := sim3.LoadState(path); err != nil || !ok {
		t.Fatalf("load old: %v %v", ok, err)
	}
	if sim3.meters[10].eAppDel != seeded || seeded == 0 {
		t.Fatalf("old state changed e_app_del: %d vs %d", sim3.meters[10].eAppDel, seeded)
	}
}
