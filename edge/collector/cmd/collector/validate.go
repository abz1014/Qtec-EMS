package main

import (
	"context"
	"fmt"
	"io"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// exitInsecure is validate's exit code when the collector can run (it reads
// meters and buffers) but cannot connect to the database securely. Scripts
// must be able to tell this from a config that stops the collector (exit 1).
const exitInsecure = 3

// cmdValidate loads the config, builds the registry and prints the poll plan.
// It returns the process exit code (0 valid, 1 invalid, exitInsecure).
func cmdValidate(path string, stdout, stderr io.Writer) int {
	cfg, err := config.Load(path)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "INVALID: %v\n", err)
		return 1
	}
	reg, err := registry.Build(cfg)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "INVALID: %v\n", err)
		return 1
	}
	printPlan(stdout, cfg, reg)
	for _, w := range cfg.Warnings {
		_, _ = fmt.Fprintf(stdout, "WARNING: %s\n", w)
	}
	shared, notes := cfg.CheckSharedAddresses(context.Background(), nil, config.AddressLookupTimeout)
	for _, w := range shared {
		_, _ = fmt.Fprintf(stdout, "WARNING: %s\n", w)
	}
	for _, n := range notes {
		_, _ = fmt.Fprintf(stdout, "NOTE: %s\n", n)
	}
	for _, w := range cfg.CheckInstall() {
		_, _ = fmt.Fprintf(stdout, "WARNING: %s\n", w)
	}
	return checkDatabaseSecurity(cfg.Database, stdout, stderr)
}

// checkDatabaseSecurity fails validate when the collector could not connect to
// this database: the installer runs validate before it changes anything.
func checkDatabaseSecurity(db config.Database, stdout, stderr io.Writer) int {
	code := 0
	fail := func(err error) {
		_, _ = fmt.Fprintf(stderr, "CANNOT CONNECT SECURELY: %v\n", err)
		code = exitInsecure
	}
	if err := db.TransportProblem(); err != nil {
		fail(err)
	}
	if db.SSLMode == "verify-full" && db.SSLRootCert == "" {
		_, _ = fmt.Fprintln(stdout, "WARNING: database.sslrootcert is not set, so the server certificate is checked against "+
			"the certificate store of this PC; for a company or site CA name its file there")
	}
	if db.SSLRootCert != "" {
		warnings, err := config.CheckCAFile(db.SSLRootCert, time.Now())
		for _, w := range warnings {
			_, _ = fmt.Fprintf(stdout, "WARNING: %s\n", w)
		}
		if err != nil {
			fail(err)
		}
	}
	if code == exitInsecure {
		_, _ = fmt.Fprintf(stderr, "This is a database security or certificate problem: the collector can run. It reads the "+
			"meters and keeps the readings in its buffer until the problem is fixed (exit code %d).\n", exitInsecure)
	}
	return code
}

func printPlan(w io.Writer, cfg *config.Config, reg *registry.Registry) {
	p := func(format string, a ...any) { _, _ = fmt.Fprintf(w, format, a...) }
	p("config OK: %s\n", cfg.Path)
	p("site %q; health http://%s; buffer %s; log %s\n", cfg.Site.ID, cfg.Health.Listen, cfg.Buffer.Path, orNone(cfg.Logging.File))
	p("database %s\n", cfg.Database.String())
	p("polling: fast %s, slow %s, sample %s, stale_factor %d\n",
		cfg.Polling.Fast, cfg.Polling.Slow, cfg.Polling.SampleInterval, cfg.Polling.StaleFactor)

	disabled := 0
	for _, d := range reg.AllDevices() {
		if !d.Enabled {
			disabled++
		}
	}
	p("%d connection(s) polled, %d device(s) configured (%d disabled)\n",
		len(reg.Connections), len(reg.AllDevices()), disabled)

	for _, c := range reg.Connections {
		cc := c.Config
		p("\nconnection %s: %s %s, timeout %s, retries %d, inter-request delay %s, %d devices\n",
			cc.ID, cc.Type, cc.Address(), cc.Timeout, cc.Retries, cc.InterRequestDelay, len(c.Devices))
		fastReq, slowReq := 0, 0
		for _, d := range c.Devices {
			p("  device %s: unit %d, template %s, %d tags, %d blocks\n",
				d.ID, d.UnitID, d.Template.Template, len(reg.AllTags(d.ID)), len(d.Blocks))
			for _, b := range d.Blocks {
				p("    block %-8s fc%d wire start %d count %d rate %s, %d tags\n",
					b.Name, b.FC, b.WireStart, b.Count, b.Rate, len(b.Tags))
				for _, tr := range b.Tags {
					if tr.Spec.Counter != nil {
						prec, _ := tr.Spec.Counter.FloatPrec()
						p("      %s: stored in %s, register x %s\n", tr.Key, tr.Unit, tr.Spec.Counter.FloatString(prec))
					}
				}
				if b.Rate == config.RateFast {
					fastReq++
				} else {
					slowReq++
				}
			}
		}
		perMin := 0.0
		if cfg.Polling.Fast > 0 {
			perMin += float64(fastReq) * 60 / cfg.Polling.Fast.Seconds()
		}
		if cfg.Polling.Slow > 0 {
			perMin += float64(slowReq) * 60 / cfg.Polling.Slow.Seconds()
		}
		p("  estimate: %d requests per fast cycle (%s), %d per slow cycle (%s), about %.0f requests/min (no retries or splits)\n",
			fastReq, cfg.Polling.Fast, slowReq, cfg.Polling.Slow, perMin)
	}
}

func orNone(s string) string {
	if s == "" {
		return "(none)"
	}
	return s
}
