package main

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"math"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
)

func TestControlReplyParsing(t *testing.T) {
	sim, _ := newTestSim(t, 10, 11)
	cases := []struct {
		line, prefix string
		quit         bool
	}{
		{"off 10", "ok unit 10 offline", false},
		{"on 10", "ok unit 10 online", false},
		{"o 10", "ok unit 10 offline", false},
		{"o 10", "ok unit 10 online", false},
		{"r 11", "ok unit 11 energy counters reset", false},
		{"alloff", "ok all 2 units offline", false},
		{"allon", "ok all 2 units online", false},
		{"pf 11 lead", "ok unit 11 pf lead", false},
		{"pf 11 lag", "ok unit 11 pf lag", false},
		{"pf 11 sideways", "err ", false},
		{"pf 11", "err ", false},
		{"gap 10 on", "ok unit 10 gap on", false},
		{"gap 10 maybe", "err ", false},
		{"gap 99 on", "err unit 99 not simulated", false},
		{"bogus", "err unknown command", false},
		{"q", "ok quit", true},
	}
	for _, c := range cases {
		got, quit := ControlReply(sim, c.line)
		if !strings.HasPrefix(got, c.prefix) || quit != c.quit || strings.Contains(got, "\n") {
			t.Errorf("%q -> %q quit=%v, want prefix %q quit=%v", c.line, got, quit, c.prefix, c.quit)
		}
	}
	if got, _ := ControlReply(sim, "s"); strings.Contains(got, "\n") || !strings.Contains(got, "unit 11") {
		t.Errorf("status reply %q", got)
	}
}

func TestControlRejectsNonLoopback(t *testing.T) {
	for _, a := range []string{"0.0.0.0:5021", "192.168.1.5:5021", ":5021", "[::]:5021"} {
		err := run(context.Background(), []string{"-listen", "127.0.0.1:0", "-control", a}, strings.NewReader(""), &bytes.Buffer{})
		if err == nil || !strings.Contains(err.Error(), "-control") {
			t.Errorf("-control %s: err = %v, want rejection", a, err)
		}
	}
}

func readPF(t *testing.T, rd driver.Reader, unit uint8) float64 {
	t.Helper()
	w, err := rd.ReadRegisters(context.Background(), unit, driver.FCReadHoldingRegisters, 3083, 2)
	if err != nil {
		t.Fatal(err)
	}
	return float64(math.Float32frombits(uint32(w[0])<<16 | uint32(w[1])))
}

func TestControlServerEffectsViaDriver(t *testing.T) {
	sim, srv := newTestSim(t, 10, 11)
	srv.SetSilentDuration(300 * time.Millisecond)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	quit := make(chan struct{}, 1)
	ln, err := ServeControl(ctx, "127.0.0.1:0", sim, func() { quit <- struct{}{} }, func(string, ...any) {})
	if err != nil {
		t.Fatal(err)
	}
	c, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	br := bufio.NewReader(c)
	send := func(cmd string) string {
		t.Helper()
		_ = c.SetDeadline(time.Now().Add(3 * time.Second))
		if _, err := c.Write([]byte(cmd + "\n")); err != nil {
			t.Fatal(err)
		}
		l, err := br.ReadString('\n')
		if err != nil {
			t.Fatalf("%s: %v", cmd, err)
		}
		return strings.TrimSpace(l)
	}
	rd := newReader(t, srv, 100*time.Millisecond)

	// alloff / allon: every unit goes silent, then answers again
	if r := send("alloff"); !strings.HasPrefix(r, "ok") {
		t.Fatal(r)
	}
	for _, u := range []uint8{10, 11} {
		if _, err := rd.ReadRegisters(context.Background(), u, driver.FCReadHoldingRegisters, 3203, 4); err == nil {
			t.Fatalf("unit %d answered while off", u)
		}
	}
	if r := send("allon"); !strings.HasPrefix(r, "ok") {
		t.Fatal(r)
	}
	time.Sleep(400 * time.Millisecond) // let the blocked silent handlers finish
	readEAct(t, rd, 10)
	readEAct(t, rd, 11)

	// pf lead / lag only on unit 11
	send("pf 11 lead")
	if got := readPF(t, rd, 11); math.Abs(got-1.05) > 1e-4 {
		t.Fatalf("lead raw PF = %v, want 1.05", got)
	}
	if got := readPF(t, rd, 10); got > 1 {
		t.Fatalf("unit 10 PF must stay computed, got %v", got)
	}
	send("pf 11 lag")
	if got := readPF(t, rd, 11); math.Abs(got-0.92) > 1e-4 {
		t.Fatalf("lag raw PF = %v, want 0.92", got)
	}

	// gap: ranges answer exception, the rest still reads; only on unit 10
	send("gap 10 on")
	for _, r := range [][2]uint16{{3033, 2}, {3093, 16}, {3030, 8}} {
		if _, err := rd.ReadRegisters(context.Background(), 10, driver.FCReadHoldingRegisters, r[0], r[1]); err == nil {
			t.Fatalf("read %v on gap unit should fail", r)
		}
	}
	if _, err := rd.ReadRegisters(context.Background(), 10, driver.FCReadHoldingRegisters, 3059, 2); err != nil {
		t.Fatalf("read outside gap: %v", err)
	}
	if _, err := rd.ReadRegisters(context.Background(), 11, driver.FCReadHoldingRegisters, 3033, 2); err != nil {
		t.Fatalf("unit 11 must be unaffected: %v", err)
	}
	send("gap 10 off")
	if _, err := rd.ReadRegisters(context.Background(), 10, driver.FCReadHoldingRegisters, 3033, 2); err != nil {
		t.Fatalf("gap off: %v", err)
	}
	if r := send("nonsense"); !strings.HasPrefix(r, "err") {
		t.Fatal(r)
	}
	if r := send("q"); !strings.HasPrefix(r, "ok") {
		t.Fatal(r)
	}
	select {
	case <-quit:
	case <-time.After(2 * time.Second):
		t.Fatal("onQuit not called")
	}
	if srv.WriteAttempts() != 0 {
		t.Fatal("write attempts")
	}
}

func TestStateRoundTrip(t *testing.T) {
	sim, _ := newTestSim(t, 10, 11)
	sim.Variation = 0
	sim.Tick(1500 * time.Millisecond) // leaves fractional remainders
	sim.meters[10].remActDel = 0.4321
	path := filepath.Join(t.TempDir(), "sub", "state.json")
	if err := sim.SaveState(path); err != nil {
		t.Fatal(err)
	}
	sim2, srv2 := newTestSim(t, 10, 11)
	loaded, err := sim2.LoadState(path)
	if err != nil || !loaded {
		t.Fatalf("load: %v %v", loaded, err)
	}
	for _, u := range []uint8{10, 11} {
		a, b := sim.meters[u], sim2.meters[u]
		if a.eActDel != b.eActDel || a.eActRec != b.eActRec || a.eReactDel != b.eReactDel || a.eReactRec != b.eReactRec ||
			a.eAppDel != b.eAppDel || a.remAppDel != b.remAppDel ||
			a.remActDel != b.remActDel || a.remReactDel != b.remReactDel || a.peakDmd != b.peakDmd {
			t.Fatalf("unit %d differs: %+v vs %+v", u, a, b)
		}
	}
	// restored counters are published to the registers
	rd := newReader(t, srv2, time.Second)
	if got := readEAct(t, rd, 10); got != sim.meters[10].eActDel {
		t.Fatalf("register %d, want %d", got, sim.meters[10].eActDel)
	}
}

func TestStateMissingAndCorrupt(t *testing.T) {
	sim, _ := newTestSim(t, 10)
	if ok, err := sim.LoadState(filepath.Join(t.TempDir(), "none.json")); ok || err != nil {
		t.Fatalf("missing: %v %v", ok, err)
	}
	bad := filepath.Join(t.TempDir(), "bad.json")
	if err := os.WriteFile(bad, []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	if ok, err := sim.LoadState(bad); ok || err == nil {
		t.Fatalf("corrupt: %v %v", ok, err)
	}
}

func TestRunPersistsStateOnExit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	var out bytes.Buffer
	args := []string{"-listen", "127.0.0.1:0", "-units", "10", "-tick", "20ms", "-state", path}
	if err := run(context.Background(), args, strings.NewReader("q\n"), &out); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("state not saved on exit: %v\n%s", err, out.String())
	}
	out.Reset()
	if err := run(context.Background(), args, strings.NewReader("q\n"), &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "restored") {
		t.Fatalf("second start did not restore:\n%s", out.String())
	}
}

// A power cut keeps only what was saved last, so the counters are saved every second.
func TestRunSavesStateEverySecond(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	ctx, cancel := context.WithCancel(context.Background())
	in, w := io.Pipe()
	done := make(chan error, 1)
	go func() {
		done <- run(ctx, []string{"-listen", "127.0.0.1:0", "-units", "10", "-state", path}, in, io.Discard)
	}()
	defer func() {
		cancel()
		_ = w.Close()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	deadline := time.Now().Add(4 * time.Second)
	for {
		if _, err := os.Stat(path); err == nil {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("no state saved within 4 s")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// What the meters counted after the last save is lost with the power. A counter must still never go back,
// so a restored counter starts a little past the saved value.
func TestRunMovesRestoredCountersForward(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	sim, _ := newTestSim(t, 10)
	if err := sim.SaveState(path); err != nil {
		t.Fatal(err)
	}
	args := []string{"-listen", "127.0.0.1:0", "-units", "10", "-tick", "1h", "-state", path}
	if err := run(context.Background(), args, strings.NewReader("q\n"), io.Discard); err != nil {
		t.Fatal(err)
	}
	after, _ := newTestSim(t, 10)
	if ok, err := after.LoadState(path); !ok || err != nil {
		t.Fatalf("load: %v %v", ok, err)
	}
	was, is := sim.meters[10], after.meters[10]
	// at least 10 s of the meter's load, and not much more
	low := int64(was.pKW * 10 / 3.6)
	for name, d := range map[string]int64{"e_act_del": is.eActDel - was.eActDel, "e_react_del": is.eReactDel - was.eReactDel, "e_app_del": is.eAppDel - was.eAppDel} {
		if name == "e_act_del" && (d < low || d > 3*low) {
			t.Fatalf("%s moved %d Wh, want %d..%d", name, d, low, 3*low)
		}
		if d <= 0 {
			t.Fatalf("%s did not move forward: %d", name, d)
		}
	}
}
