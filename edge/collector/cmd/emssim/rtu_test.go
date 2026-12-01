package main

import (
	"bytes"
	"context"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
)

func TestRTUOverTCPRejectsNonLoopback(t *testing.T) {
	for _, a := range []string{"0.0.0.0:5022", "192.168.1.5:5022", ":5022", "[::]:5022"} {
		err := run(context.Background(), []string{"-listen", "127.0.0.1:0", "-rtu-over-tcp", a}, strings.NewReader(""), &bytes.Buffer{})
		if err == nil || !strings.Contains(err.Error(), "-rtu-over-tcp") {
			t.Errorf("-rtu-over-tcp %s: err = %v, want rejection", a, err)
		}
	}
}

type lockedBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuf) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

func TestRTUOverTCPServesSimulator(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	out := &lockedBuf{}
	done := make(chan error, 1)
	go func() {
		done <- run(ctx, []string{"-listen", "127.0.0.1:0", "-rtu-over-tcp", "127.0.0.1:0", "-units", "10,11"}, strings.NewReader(""), out)
	}()
	re := regexp.MustCompile(`rtu-over-tcp listening on (127\.0\.0\.1:\d+)`)
	var addr string
	deadline := time.Now().Add(5 * time.Second)
	for addr == "" && time.Now().Before(deadline) {
		if m := re.FindStringSubmatch(out.String()); m != nil {
			addr = m[1]
		}
		time.Sleep(20 * time.Millisecond)
	}
	if addr == "" {
		t.Fatalf("no rtu-over-tcp address logged:\n%s", out.String())
	}
	host, port, _ := strings.Cut(addr, ":")
	var p int
	for _, c := range port {
		p = p*10 + int(c-'0')
	}
	rd, err := driver.New(driver.Options{Type: "modbus_rtu_over_tcp", Host: host, Port: p, Timeout: time.Second})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rd.Close() }()
	for _, u := range []uint8{10, 11} {
		w, err := rd.ReadRegisters(context.Background(), u, driver.FCReadHoldingRegisters, 3203, 4)
		if err != nil {
			t.Fatalf("unit %d: %v", u, err)
		}
		if len(w) != 4 {
			t.Fatalf("unit %d: %d words", u, len(w))
		}
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("run did not return")
	}
}
