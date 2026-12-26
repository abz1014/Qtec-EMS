// Command emssim is a standalone Modbus TCP simulator of PM5500 meters with
// increasing energy counters. It is the fallback for the Phase 2a soak test
// when the Modbus Slave program's evaluation limits block long runs.
//
// Usage:
//
//	emssim [-listen 127.0.0.1:5020] [-units 10,11,12,13] [-tick 1s]
//
// -listen must be a loopback address. Interactive commands on stdin:
//
//	o <unit>  toggle the unit offline (silent, clients time out) / online
//	r <unit>  reset the unit's energy counters to 0 (counter reset test)
//	on|off <unit>  set the unit online / offline explicitly
//	pf <unit> lead|lag  force the raw PF register to 1.05 (lead) or 0.92 (lag)
//	gap <unit> on|off   reject registers 3034-3035 and 3094-3109 (exception 02, block split)
//	load <unit> <kW>|auto  override the unit's load live / return to its profile
//	alloff | allon      all units offline / online (simulated cable pull)
//	s         print status (online, p_total, e_act_del per unit)
//	q         quit
//
// -profiles / -profile-file give units a time-of-day load profile (see
// docs/emssim-profiles.md); without them every unit keeps its fixed load.
//
// -control <loopback addr> (default off) serves the same commands over TCP, one
// line per command, one reply line "ok ..." or "err ...". -state <file>
// persists the energy counters every second and on exit and loads them at start.
//
// -incomer <unit> (default off) makes that unit the site incomer: its kW and
// energy follow the other units so they are always 95-97 % of it (3-5 % losses).
//
// -rtu-over-tcp <loopback addr> (default off) additionally serves the simulated
// units as Modbus RTU framing over TCP (a serial gateway in transparent mode):
// an rtubridge in front of the Modbus TCP listener, so the collector's
// modbus_rtu_over_tcp connection type can be tested end to end.
//
// Ctrl+C also quits cleanly. The simulator is read-only (writes are refused).
package main

import (
	"bufio"
	"context"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/test/rtubridge"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

const statusEvery = 60 * time.Second

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "emssim:", err)
		os.Exit(1)
	}
}

// validateListen rejects any non-loopback listen address.
func validateListen(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("bad -listen %q: %w", addr, err)
	}
	if p, err := strconv.Atoi(port); err != nil || p < 0 || p > 65535 {
		return fmt.Errorf("bad port in -listen %q", addr)
	}
	if host == "localhost" {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("-listen %q is not a loopback address (use 127.0.0.1 or ::1)", addr)
	}
	return nil
}

// parseUnits parses "10,11,12,13".
func parseUnits(s string) ([]uint8, error) {
	var out []uint8
	seen := map[int]bool{}
	for _, p := range strings.Split(s, ",") {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || n > 247 {
			return nil, fmt.Errorf("bad unit %q (want 1..247)", p)
		}
		if !seen[n] {
			seen[n] = true
			out = append(out, uint8(n))
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("-units is empty")
	}
	return out, nil
}

func logf(out io.Writer, format string, a ...any) {
	_, _ = fmt.Fprintf(out, "%s %s\n", time.Now().Format("2006-01-02T15:04:05.000Z07:00"), fmt.Sprintf(format, a...))
}

func run(ctx context.Context, args []string, in io.Reader, out io.Writer) error {
	fs := flag.NewFlagSet("emssim", flag.ContinueOnError)
	fs.SetOutput(out)
	listen := fs.String("listen", "127.0.0.1:5020", "Modbus TCP listen address (loopback only)")
	units := fs.String("units", "10,11,12,13", "comma-separated unit IDs to simulate")
	tick := fs.Duration("tick", time.Second, "simulation tick interval")
	control := fs.String("control", "", "optional loopback TCP control listener, e.g. 127.0.0.1:5021 (default off)")
	rtuOverTCP := fs.String("rtu-over-tcp", "", "optional loopback listener serving the simulator as Modbus RTU over TCP, e.g. 127.0.0.1:5022 (default off)")
	profiles := fs.String("profiles", "", "load profiles, unit=shape:base-peak[:noise%[:pfmin-pfmax]] comma-separated, e.g. 11=hvac:20-60,12=production:30-90:3 (default: fixed load)")
	profileFile := fs.String("profile-file", "", "YAML or JSON file mapping unit -> profile (shape, base_kw, peak_kw, noise_pct, pf_min, pf_max); -profiles entries override it")
	incomer := fs.Int("incomer", 0, "unit that is the site incomer: its load is derived from the other units (they are 95-97 % of it, losses 3-5 %); 0 = off")
	tzName := fs.String("tz", DefaultTZ, "time zone the load shapes follow")
	statePath := fs.String("state", "", "optional JSON file that persists the energy counters")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := validateListen(*listen); err != nil {
		return err
	}
	ids, err := parseUnits(*units)
	if err != nil {
		return err
	}
	if *tick <= 0 {
		return fmt.Errorf("-tick must be positive")
	}
	if *control != "" {
		if err := validateListen(*control); err != nil {
			return fmt.Errorf("-control: %w", err)
		}
	}
	if *rtuOverTCP != "" {
		if err := validateListen(*rtuOverTCP); err != nil {
			return fmt.Errorf("-rtu-over-tcp: %w", err)
		}
	}
	profs := map[uint8]Profile{}
	if *profileFile != "" {
		if profs, err = LoadProfileFile(*profileFile); err != nil {
			return fmt.Errorf("-profile-file: %w", err)
		}
	}
	if *profiles != "" {
		fp, err := ParseProfilesFlag(*profiles)
		if err != nil {
			return fmt.Errorf("-profiles: %w", err)
		}
		for u, p := range fp {
			profs[u] = p
		}
	}
	loc, err := LoadLocation(*tzName)
	if err != nil {
		return fmt.Errorf("-tz: %w", err)
	}
	out = &syncWriter{w: out}

	srv, err := simserver.Start(*listen)
	if err != nil {
		return err
	}
	defer srv.Stop()
	sim := NewSim(srv, ids)
	if *incomer != 0 {
		if *incomer < 1 || *incomer > 247 {
			return fmt.Errorf("bad -incomer %d (want 1..247)", *incomer)
		}
	}
	if len(profs) > 0 {
		if err := sim.SetProfiles(profs, loc); err != nil {
			return err
		}
		logf(out, "load profiles active for %d unit(s), time zone %s", len(profs), loc)
	}
	if *incomer != 0 {
		if err := sim.SetIncomer(uint8(*incomer)); err != nil {
			return err
		}
		logf(out, "incomer unit %d: load derived from the other units (children 95-97 %%)", *incomer)
	}
	logf(out, "emssim listening on %s units=%v tick=%s (commands: o|on|off|r <unit>, pf <unit> lead|lag, gap <unit> on|off, load <unit> <kW>|auto, alloff, allon, s, q)", srv.Addr(), ids, *tick)

	if *rtuOverTCP != "" {
		br, err := rtubridge.Start(*rtuOverTCP, srv.Addr())
		if err != nil {
			return fmt.Errorf("-rtu-over-tcp: %w", err)
		}
		defer br.Close()
		logf(out, "rtu-over-tcp listening on %s (RTU framing + CRC, forwards to %s)", br.Addr(), srv.Addr())
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	if *statePath != "" {
		p, err := filepath.Abs(*statePath)
		if err != nil {
			return err
		}
		loaded, err := sim.LoadState(p)
		if err != nil {
			logf(out, "state: %v (starting from defaults)", err)
		} else if loaded {
			sim.AdvanceRestored()
			logf(out, "state: counters restored from %s", p)
		}
		defer func() {
			if err := sim.SaveState(p); err != nil {
				logf(out, "state: save on exit failed: %v", err)
			}
		}()
		go func() {
			t := time.NewTicker(time.Second)
			defer t.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-t.C:
					if err := sim.SaveState(p); err != nil {
						logf(out, "state: save failed: %v", err)
					}
				}
			}
		}()
	}
	if *control != "" {
		ln, err := ServeControl(ctx, *control, sim, cancel, func(f string, a ...any) { logf(out, f, a...) })
		if err != nil {
			return err
		}
		logf(out, "control listening on %s", ln.Addr())
	}

	lines := make(chan string)
	go func() {
		sc := bufio.NewScanner(in)
		for sc.Scan() {
			select {
			case lines <- sc.Text():
			case <-ctx.Done():
				return
			}
		}
	}()

	tk := time.NewTicker(*tick)
	defer tk.Stop()
	st := time.NewTicker(statusEvery)
	defer st.Stop()
	last := time.Now()
	for {
		select {
		case <-ctx.Done():
			logf(out, "shutting down")
			return nil
		case now := <-tk.C:
			sim.Tick(now.Sub(last))
			last = now
			// the server keeps every request for tests; nobody reads them here, and a week of polling
			// would fill the memory
			srv.ResetRequests()
		case <-st.C:
			logf(out, "status\n%s", sim.Status())
		case line := <-lines:
			if strings.TrimSpace(line) == "" {
				continue
			}
			res, err := sim.Apply(line)
			if err != nil {
				logf(out, "command %q: error: %v", strings.TrimSpace(line), err)
				continue
			}
			logf(out, "command %q: %s", strings.TrimSpace(line), res.Msg)
			if res.Quit {
				return nil
			}
		}
	}
}
