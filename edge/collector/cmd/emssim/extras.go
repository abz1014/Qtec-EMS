package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// syncWriter serialises writes from the main loop and control connections.
type syncWriter struct {
	mu sync.Mutex
	w  io.Writer
}

func (s *syncWriter) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.w.Write(p)
}

// ControlReply runs one control line and returns the one-line reply
// ("ok ..." or "err ...") and whether the simulator should quit.
func ControlReply(sim *Sim, line string) (string, bool) {
	res, err := sim.Apply(line)
	if err != nil {
		return "err " + oneLine(err.Error()), false
	}
	return "ok " + oneLine(res.Msg), res.Quit
}

func oneLine(s string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(s, "\n", " ; ")), " ")
}

// ServeControl listens on addr (loopback only, validated by the caller) and
// serves line-based commands until ctx is done. onQuit is called when a
// connection sends q. It returns the bound listener.
func ServeControl(ctx context.Context, addr string, sim *Sim, onQuit func(), logf func(string, ...any)) (net.Listener, error) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("control listen %s: %w", addr, err)
	}
	go func() { <-ctx.Done(); _ = ln.Close() }()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go serveControlConn(ctx, c, sim, onQuit, logf)
		}
	}()
	return ln, nil
}

func serveControlConn(ctx context.Context, c net.Conn, sim *Sim, onQuit func(), logf func(string, ...any)) {
	defer func() { _ = c.Close() }()
	go func() { <-ctx.Done(); _ = c.Close() }()
	sc := bufio.NewScanner(c)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		reply, quit := ControlReply(sim, line)
		logf("control %q: %s", line, reply)
		_, _ = fmt.Fprintln(c, reply)
		if quit {
			onQuit()
			return
		}
	}
}

// ---- persistent counters ------------------------------------------------

type meterState struct {
	EActDel     int64   `json:"e_act_del"`
	EActRec     int64   `json:"e_act_rec"`
	EReactDel   int64   `json:"e_react_del"`
	EReactRec   int64   `json:"e_react_rec"`
	EAppDel     *int64  `json:"e_app_del,omitempty"` // nil in state files written before e_app_del existed
	RemAppDel   float64 `json:"rem_app_del"`
	RemActDel   float64 `json:"rem_act_del"`
	RemReactDel float64 `json:"rem_react_del"`
	PeakDmd     float64 `json:"peak_dmd"`
}

type stateFile struct {
	Saved  time.Time             `json:"saved"`
	Meters map[string]meterState `json:"meters"`
}

// SaveState writes the energy counters (and fractional remainders) of all
// units to path atomically (temp file + rename).
func (s *Sim) SaveState(path string) error {
	s.mu.Lock()
	sf := stateFile{Saved: time.Now().UTC(), Meters: map[string]meterState{}}
	for id, m := range s.meters {
		appDel := m.eAppDel
		sf.Meters[fmt.Sprint(id)] = meterState{m.eActDel, m.eActRec, m.eReactDel, m.eReactRec, &appDel, m.remAppDel, m.remActDel, m.remReactDel, m.peakDmd}
	}
	s.mu.Unlock()
	b, err := json.MarshalIndent(sf, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// LoadState restores counters from path. A missing file is not an error
// (loaded=false). Units not simulated are ignored.
func (s *Sim) LoadState(path string) (bool, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var sf stateFile
	if err := json.Unmarshal(b, &sf); err != nil {
		return false, fmt.Errorf("state file %s: %w", path, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, m := range s.meters {
		ms, ok := sf.Meters[fmt.Sprint(id)]
		if !ok {
			continue
		}
		m.eActDel, m.eActRec, m.eReactDel, m.eReactRec = ms.EActDel, ms.EActRec, ms.EReactDel, ms.EReactRec
		m.remActDel, m.remReactDel, m.peakDmd = ms.RemActDel, ms.RemReactDel, ms.PeakDmd
		// State files written before e_app_del existed lack it: keep the seeded value (nil = absent; an explicit 0 persists).
		if ms.EAppDel != nil {
			m.eAppDel, m.remAppDel = *ms.EAppDel, ms.RemAppDel
		}
		s.publish(m)
	}
	return true, nil
}
