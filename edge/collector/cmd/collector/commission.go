package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/commission"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
)

const commissionUsage = `Usage:
  collector dump       -device ID [flags]   raw register dump (read-only)
  collector commission -device ID [flags]   commissioning report (read-only)

Both commands read only (Modbus function codes 3 and 4) and never write to a meter.
Stop the collector service first: the commands refuse to run while it is running, and also when the
state of the service cannot be read (unless --collector-stopped-confirmed is given).

Where the meter comes from (use one):
  -device ID        a device from the site config (connection, unit id and template come from it)
  or direct flags:  -type modbus_tcp|modbus_rtu_over_tcp|modbus_rtu  -unit N  -template-file FILE
                    -host H -port P            (tcp types)
                    -serial-port S -baud N -parity none|even|odd -stop-bits 1|2 [-data-bits 8]  (modbus_rtu)
Common flags:
  -config path      site config file (default: config\site.yaml next to the executable)
  -timeout D        per-request timeout (default: from the connection, else 1s; 0 = the driver default, 2s)
  -retries N        retries after timeout, connection error or bad CRC (default: from the connection, else 2)
  -inter-request-delay D   pause between requests (default: from the connection, else 20ms)
  -unit N           override the unit id
  -max-comm-failures N   stop after N communication failures in a row, 0 = never (default 3)

dump flags:
  -fc 3|4           holding (3, default) or input (4) registers
  -start N -count N first register and number of registers
  -block NAME       use a template block's function, start and count instead
  -addressing one_based|zero_based   numbering of -start (default: the template's; required without a template)
  -csv FILE  -json FILE   also write the dump to a file

  -force            overwrite an output file that already exists (without it the command refuses).
                    The new file is written to a temporary file in the same folder and then replaces the old
                    one; if the write fails, the old file is kept untouched.
  --collector-stopped-confirmed   use ONLY when the state of the collector service cannot be read (the command
                    refuses then): you confirm by hand that the service is stopped. It does not override a
                    service that is running; that is always refused.

commission flags:
  -samples N        read every point N times (default 1)
  -interval D       pause between samples (default 1s)
  -out FILE         write the Markdown report to FILE (default: print it)
  -csv FILE         also write one CSV row per point per sample
  -json FILE        also write the report as JSON; the API CLI "commissioning render" makes the PDF and Excel files from it
  -nominal-voltage V      nominal line-to-neutral voltage (checks v_an, v_bn, v_cn within +/-10%); no default
  -nominal-voltage-ll V   nominal line-to-line voltage (checks v_ab, v_bc, v_ca within +/-10%); no default
  -feeder importing       the feeder imports power, so a negative per-phase kW is a fail; no default
  -engineer NAME -engineer-role TEXT   name and role printed in the sign-off section (free text; one
  -client-rep NAME -client-rep-role TEXT   without the other is refused; both optional as a pair)

Both commands refuse to run while the collector service is running (two masters must never share a line),
and refuse to overwrite an existing output file unless -force is given. A dump reads at most 2000 registers
and a single read at most 125. The commission result is PASS, FAIL or INCOMPLETE: FAIL when any value fails
(limits are fixed, see the guide) or a read failed; INCOMPLETE when nothing failed but a REQUIRED check was
not checked or not verified (for example no nominal voltage given, a register number not configured, or a
phase below 5 % of the CT primary so CT polarity cannot be proven).
Power quality checks (THD) are optional and never change the result. THD of current above 100 % is only a
warning, and is not applicable below 10 % of the CT primary.
Output files are checked before the meter is read.
An output file may not be the site config (also the one in the default place) or a template in use,
not even with -force, and nothing may be written in the bin, config, secrets, data or logs folder of an
installed site.
Sign-off names and roles are at most 200 characters each.
Every reading is judged (-samples N): one bad reading fails that check. A phase with exactly 0 kW shows
"not verified", whatever its current.
Exit code: 0 PASS (every read succeeded); 1 FAIL (a meter read failed or the result is fail); 2 the check
was not completed: the run could not start (command or usage error, bad config or template, bad flag or
value, no or unknown device, a name without a role, an output file that exists or cannot be written,
collector running or its state unreadable) or the report could not be saved after the read; 3 INCOMPLETE.
`

type probeFlags struct {
	cfgPath, device, connType, host, serialPort, parity, templateFile string
	port, baud, dataBits, stopBits, unit, retries, maxFail            int
	timeout, delay                                                    time.Duration

	// dump
	fc, start, count       int
	block, addressing      string
	csvPath, jsonPath, out string
	samples                int
	interval               time.Duration

	force                 bool
	stoppedConfirmed      bool
	nominalLN, nominalLL  float64
	feeder, engineer, rep string
	engineerRole, repRole string
}

// checkLimitFlags validates the sign-off flags and copies them into the facts.
func checkLimitFlags(f probeFlags, set map[string]bool, t *target) error {
	for _, n := range []string{"nominal-voltage", "nominal-voltage-ll"} {
		if set[n] {
			v := f.nominalLN
			if n == "nominal-voltage-ll" {
				v = f.nominalLL
			}
			if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
				return fmt.Errorf("-%s must be a positive number of volts (got %v)", n, v)
			}
		}
	}
	if set["feeder"] && f.feeder != commission.FeederImporting {
		return fmt.Errorf("-feeder must be %q (got %q); no other direction has a limit yet", commission.FeederImporting, f.feeder)
	}
	if set["nominal-voltage"] {
		v := f.nominalLN
		t.facts.NominalLN = &v
	}
	if set["nominal-voltage-ll"] {
		v := f.nominalLL
		t.facts.NominalLL = &v
	}
	t.facts.Feeder, t.facts.Engineer, t.facts.ClientRep = f.feeder, f.engineer, f.rep
	t.facts.EngineerRole, t.facts.ClientRepRole = f.engineerRole, f.repRole
	if why := t.facts.SignoffProblem(); why != "" {
		return errors.New(why)
	}
	return nil
}

func isProbeCommand(name string) bool { return name == "dump" || name == "commission" }

// cmdProbe runs the dump or commission subcommand.
func cmdProbe(name string, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var f probeFlags
	fs.StringVar(&f.cfgPath, "config", "", "")
	fs.StringVar(&f.device, "device", "", "")
	fs.StringVar(&f.connType, "type", "", "")
	fs.StringVar(&f.host, "host", "", "")
	fs.IntVar(&f.port, "port", 0, "")
	fs.StringVar(&f.serialPort, "serial-port", "", "")
	fs.IntVar(&f.baud, "baud", 0, "")
	fs.IntVar(&f.dataBits, "data-bits", 8, "")
	fs.StringVar(&f.parity, "parity", "", "")
	fs.IntVar(&f.stopBits, "stop-bits", 0, "")
	fs.StringVar(&f.templateFile, "template-file", "", "")
	fs.IntVar(&f.unit, "unit", -1, "")
	fs.DurationVar(&f.timeout, "timeout", 0, "")
	fs.IntVar(&f.retries, "retries", -1, "")
	fs.DurationVar(&f.delay, "inter-request-delay", -1, "")
	fs.IntVar(&f.maxFail, "max-comm-failures", 3, "")
	fs.StringVar(&f.csvPath, "csv", "", "")
	fs.StringVar(&f.jsonPath, "json", "", "")
	fs.BoolVar(&f.force, "force", false, "")
	fs.BoolVar(&f.stoppedConfirmed, "collector-stopped-confirmed", false, "")
	switch name {
	case "dump":
		fs.IntVar(&f.fc, "fc", 3, "")
		fs.IntVar(&f.start, "start", 0, "")
		fs.IntVar(&f.count, "count", 0, "")
		fs.StringVar(&f.block, "block", "", "")
		fs.StringVar(&f.addressing, "addressing", "", "")
	case "commission":
		fs.Float64Var(&f.nominalLN, "nominal-voltage", 0, "")
		fs.Float64Var(&f.nominalLL, "nominal-voltage-ll", 0, "")
		fs.StringVar(&f.feeder, "feeder", "", "")
		fs.StringVar(&f.engineer, "engineer", "", "")
		fs.StringVar(&f.rep, "client-rep", "", "")
		fs.StringVar(&f.engineerRole, "engineer-role", "", "")
		fs.StringVar(&f.repRole, "client-rep-role", "", "")
		fs.IntVar(&f.samples, "samples", 1, "")
		fs.DurationVar(&f.interval, "interval", time.Second, "")
		fs.StringVar(&f.out, "out", "", "")
	}
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			_, _ = io.WriteString(stdout, commissionUsage)
			return 0
		}
		_, _ = fmt.Fprintf(stderr, "collector %s: %v\n\n%s", name, err, commissionUsage)
		return 2
	}
	if fs.NArg() > 0 {
		_, _ = fmt.Fprintf(stderr, "collector %s: unexpected argument %q\n\n%s", name, fs.Arg(0), commissionUsage)
		return 2
	}
	set := map[string]bool{}
	fs.Visit(func(fl *flag.Flag) { set[fl.Name] = true })

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	tgt, err := resolveTarget(f, set)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", name, err)
		return exitNotCompleted
	}
	// Check the values of the flags before anything else touches a file or the line.
	if name == "dump" && f.count > commission.MaxDumpRegisters {
		_, _ = fmt.Fprintf(stderr, "collector dump: a dump reads at most %d registers (asked for %d); dump in several parts\n", commission.MaxDumpRegisters, f.count)
		return exitNotCompleted
	}
	if err := checkDistinctOutputs(f.out, f.csvPath, f.jsonPath); err != nil {
		_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", name, err)
		return exitNotCompleted
	}
	if name == "commission" && f.samples < 1 {
		_, _ = fmt.Fprintf(stderr, "collector commission: -samples must be at least 1\n")
		return exitNotCompleted
	}
	if name == "commission" {
		if err := checkLimitFlags(f, set, &tgt); err != nil {
			_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", name, err)
			return exitNotCompleted
		}
	}
	// -force must never replace the file the run is configured by.
	if err := checkNotInUse(tgt.inUse, f.out, f.csvPath, f.jsonPath); err != nil {
		_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", name, err)
		return exitNotCompleted
	}
	cfgUsed := f.cfgPath
	if f.device != "" && cfgUsed == "" {
		cfgUsed = defaultConfigPath(executableDir())
	}
	if err := checkOutsideInstall(installRoots(executableDir(), cfgUsed), f.out, f.csvPath, f.jsonPath); err != nil {
		_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", name, err)
		return exitNotCompleted
	}
	// Two masters on one line collide: refuse while the collector service runs
	// (owner answer 129). Nothing has been sent to the meter yet.
	// When the state cannot be read the command refuses too (owner F4), unless
	// the engineer confirms by hand that the service is stopped.
	if running, err := collectorServiceRunning(); err != nil {
		if !f.stoppedConfirmed {
			_, _ = fmt.Fprintf(stderr, "collector %s: could not check whether the %s service is running (%v). Nothing was read. Stop the service and check it by hand, then run again with --collector-stopped-confirmed.\n", name, serviceName, err)
			return exitNotCompleted
		}
		_, _ = fmt.Fprintf(stderr, "collector %s: warning: could not check whether the %s service is running (%v); continuing because --collector-stopped-confirmed was given\n", name, serviceName, err)
	} else if running {
		_, _ = fmt.Fprintf(stderr, "collector %s: the %s service is running. Stop it first (collector stop, in an administrator terminal), run this command, then start it again (collector start). Nothing was read.\n", name, serviceName)
		return exitNotCompleted
	}
	// Check the output files before the meter is read, so a typo in a path
	// does not waste a run on site; an existing file is refused without -force
	// (owner answer 128).
	for _, p := range []string{f.out, f.csvPath, f.jsonPath} {
		if err := checkWritable(p, f.force); err != nil {
			_, _ = fmt.Fprintf(stderr, "collector %s: cannot write output file: %v\n", name, err)
			return exitNotCompleted
		}
	}
	reader, err := driver.New(tgt.opts)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", name, err)
		return exitNotCompleted
	}
	defer func() { _ = reader.Close() }()
	q := &commission.Requester{
		Reader: reader, Unit: tgt.unit, Retries: tgt.retries, Delay: tgt.delay, MaxCommFailures: f.maxFail,
	}
	if name == "dump" {
		return runDump(ctx, q, tgt, f, set, stdout, stderr)
	}
	return runCommission(ctx, q, tgt, f, stdout, stderr)
}

// target is the meter to talk to.
type target struct {
	opts    driver.Options
	unit    uint8
	retries int
	delay   time.Duration
	tpl     *config.Template // may be nil for dump
	facts   commission.Facts
	inUse   []string // settings files the run reads; never an output
}

func resolveTarget(f probeFlags, set map[string]bool) (target, error) {
	var t target
	var cc config.Connection
	switch {
	case f.device != "":
		for _, n := range []string{"type", "host", "port", "serial-port", "baud", "data-bits", "parity", "stop-bits", "template-file"} {
			if set[n] {
				return t, fmt.Errorf("-%s cannot be combined with -device (the connection comes from the config)", n)
			}
		}
		p := f.cfgPath
		if p == "" {
			p = defaultConfigPath(exeDir())
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			return t, fmt.Errorf("resolve config path: %w", err)
		}
		cfg, err := config.Load(abs)
		if err != nil {
			return t, fmt.Errorf("config: %w", err)
		}
		var dev *config.Device
		for i := range cfg.Devices {
			if cfg.Devices[i].ID == f.device {
				dev = &cfg.Devices[i]
			}
		}
		if dev == nil {
			ids := make([]string, 0, len(cfg.Devices))
			for _, d := range cfg.Devices {
				ids = append(ids, d.ID)
			}
			return t, fmt.Errorf("device %q is not in the config (devices: %s)", f.device, strings.Join(ids, ", "))
		}
		c := cfg.Connection(dev.Connection)
		if c == nil {
			return t, fmt.Errorf("device %q: unknown connection %q", dev.ID, dev.Connection)
		}
		if dev.UnitID < 0 || dev.UnitID > 255 {
			return t, fmt.Errorf("device %q: unit_id %d does not fit a unit id", dev.ID, dev.UnitID)
		}
		cc = *c
		// Also the site config in the default place when -config names another.
		t.inUse = append([]string{abs}, installedFiles(executableDir())...)
		t.inUse = append(t.inUse, yamlFiles(cfg.TemplatesDir)...)
		t.facts.SiteName = cfg.Site.Name
		for _, d := range cfg.Devices {
			t.inUse = append(t.inUse, filepath.Join(cfg.TemplatesDir, d.Template+".yaml"))
		}
		t.unit = uint8(dev.UnitID)
		t.tpl = cfg.Template(dev.Template)
		t.facts.DeviceID, t.facts.DeviceName = dev.ID, dev.Name
	case f.connType != "":
		cc = config.Connection{
			ID: "direct", Type: f.connType, Host: f.host, Port: f.port,
			Timeout: config.DefaultTimeout, Retries: config.DefaultRetries, InterRequestDelay: config.DefaultInterRequestDelay,
			SerialPort: f.serialPort, Baud: f.baud, DataBits: f.dataBits, Parity: f.parity, StopBits: f.stopBits,
		}
		if f.unit < 0 {
			return t, errors.New("direct mode needs -unit")
		}
		if f.templateFile != "" {
			tpl, err := config.LoadTemplate(f.templateFile)
			if err != nil {
				return t, fmt.Errorf("template: %w", err)
			}
			t.tpl = tpl
		}
		// The installed service's files are protected also when this run does
		// not read them.
		for _, p := range append([]string{f.templateFile, f.cfgPath}, installedFiles(executableDir())...) {
			if p != "" {
				t.inUse = append(t.inUse, p)
			}
		}
		t.facts.DeviceID = "direct-unit-" + fmt.Sprint(f.unit)
	default:
		return t, errors.New("say which meter: -device ID (from the site config) or -type with the direct flags")
	}
	if f.unit >= 0 {
		if f.unit > 255 {
			return t, fmt.Errorf("-unit %d out of range 0..255", f.unit)
		}
		t.unit = uint8(f.unit)
	}
	if set["timeout"] {
		cc.Timeout = f.timeout
	}
	if set["retries"] {
		if f.retries < 0 {
			return t, fmt.Errorf("-retries must be 0 or more (got %d)", f.retries)
		}
		cc.Retries = f.retries
	}
	if set["inter-request-delay"] {
		if f.delay < 0 {
			return t, fmt.Errorf("-inter-request-delay must be 0 or more (got %s)", f.delay)
		}
		cc.InterRequestDelay = f.delay
	}
	if set["interval"] && f.interval < 0 {
		return t, fmt.Errorf("-interval must be 0 or more (got %s)", f.interval)
	}
	if set["timeout"] && f.timeout < 0 {
		return t, fmt.Errorf("-timeout must be 0 or more (got %s)", f.timeout)
	}
	if f.maxFail < 0 {
		return t, errors.New("-max-comm-failures must be 0 or more")
	}
	t.opts = driver.Options{
		Type: cc.Type, Host: cc.Host, Port: cc.Port, Timeout: cc.Timeout, SerialPort: cc.SerialPort,
		Baud: cc.Baud, DataBits: cc.DataBits, Parity: cc.Parity, StopBits: cc.StopBits,
	}
	t.retries, t.delay = cc.Retries, cc.InterRequestDelay
	t.facts = commission.Facts{
		Version: version, Platform: fmt.Sprintf("%s/%s", goos(), goarch()),
		DeviceID: t.facts.DeviceID, DeviceName: t.facts.DeviceName, SiteName: t.facts.SiteName,
		ConnID: cc.ID, ConnType: cc.Type, Endpoint: endpointText(cc), UnitID: t.unit,
		Timeout: cc.Timeout, Retries: cc.Retries, Delay: cc.InterRequestDelay,
		Samples: f.samples, Interval: f.interval, MaxCommFailures: f.maxFail,
	}
	return t, nil
}

func endpointText(c config.Connection) string {
	if c.Type == config.TypeModbusRTU {
		return fmt.Sprintf("%s %d baud, parity %s, %d stop bit(s)", c.SerialPort, c.Baud, c.Parity, c.StopBits)
	}
	return c.Address()
}

func runDump(ctx context.Context, q *commission.Requester, t target, f probeFlags, set map[string]bool, stdout, stderr io.Writer) int {
	req := commission.DumpRequest{Start: f.start, Count: f.count}
	fcNum := f.fc
	if t.tpl != nil {
		req.Addressing, req.MaxBlock = t.tpl.Addressing, t.tpl.MaxBlock
	}
	if f.block != "" {
		if t.tpl == nil {
			return refuse(stderr, "dump", errors.New("-block needs a template"))
		}
		b := t.tpl.Block(f.block)
		if b == nil {
			return refuse(stderr, "dump", fmt.Errorf("template %s has no block %q", t.tpl.Template, f.block))
		}
		if set["fc"] || set["start"] || set["count"] {
			return refuse(stderr, "dump", errors.New("-block cannot be combined with -fc, -start or -count"))
		}
		fcNum, req.Start, req.Count = b.Function, b.Start, b.Count
	}
	if f.addressing != "" {
		req.Addressing = config.Addressing(f.addressing)
	}
	if req.Addressing == "" {
		return refuse(stderr, "dump", errors.New("-addressing one_based|zero_based is required when there is no template"))
	}
	if req.Count == 0 {
		return refuse(stderr, "dump", errors.New("say how many registers: -count N (or -block NAME)"))
	}
	fc, err := driver.ParseFunctionCode(fcNum)
	if err != nil {
		return refuse(stderr, "dump", err)
	}
	req.FC = fc

	res, err := commission.Dump(ctx, q, t.tpl, req)
	if err != nil {
		return refuse(stderr, "dump", err)
	}
	res.Device = t.facts.DeviceID
	if err := res.WriteTable(stdout); err != nil {
		return unsaved(stderr, "dump", err)
	}
	code := 0
	for _, r := range res.Rows {
		if r.Read != commission.ClassOK {
			code = 1
			break
		}
	}
	if f.csvPath != "" {
		if err := writeFile(f.csvPath, res.WriteCSV); err != nil {
			return unsaved(stderr, "dump", err)
		}
		_, _ = fmt.Fprintf(stdout, "\nCSV written to %s\n", f.csvPath)
	}
	if f.jsonPath != "" {
		if err := writeFile(f.jsonPath, res.WriteJSON); err != nil {
			return unsaved(stderr, "dump", err)
		}
		_, _ = fmt.Fprintf(stdout, "JSON written to %s\n", f.jsonPath)
	}
	return code
}

func runCommission(ctx context.Context, q *commission.Requester, t target, f probeFlags, stdout, stderr io.Writer) int {
	if t.tpl == nil {
		return refuse(stderr, "commission", errors.New("a template is needed (-device from the config, or -template-file)"))
	}
	if f.samples < 1 {
		return refuse(stderr, "commission", errors.New("-samples must be at least 1"))
	}
	t.facts.Samples = f.samples
	rep, err := commission.Commission(ctx, q, t.tpl, t.facts)
	if err != nil {
		return refuse(stderr, "commission", err)
	}
	if f.out != "" {
		err = writeFile(f.out, rep.WriteMarkdown)
		if err != nil {
			return unsaved(stderr, "commission", err)
		}
		_, _ = fmt.Fprintf(stdout, "Commissioning report written to %s (%d point(s), %d request(s), %d retries)\n",
			f.out, len(rep.Points), rep.Stats.Attempts, rep.Stats.RetriesUsed)
	} else if err := rep.WriteMarkdown(stdout); err != nil {
		return unsaved(stderr, "commission", err)
	}
	if f.csvPath != "" {
		if err := writeFile(f.csvPath, rep.WriteCSV); err != nil {
			return unsaved(stderr, "commission", err)
		}
		_, _ = fmt.Fprintf(stdout, "CSV written to %s\n", f.csvPath)
	}
	if f.jsonPath != "" {
		if err := writeFile(f.jsonPath, rep.WriteJSON); err != nil {
			return unsaved(stderr, "commission", err)
		}
		_, _ = fmt.Fprintf(stdout, "JSON written to %s\n", f.jsonPath)
	}
	vd := commission.Judge(rep)
	_, _ = fmt.Fprintf(stdout, "Result: %s\n", strings.ToUpper(string(vd.Overall)))
	switch vd.Overall {
	case commission.StatusPass:
		return exitPass
	case commission.StatusIncomplete:
		return exitIncomplete
	}
	return exitFail
}

// Exit codes (owner answer 9, and answer 53 of 24 December). exitFail is a
// failed result, which includes a failed meter read; exitNotCompleted is every
// case where the check was not completed: the run could not start, or its report
// could not be saved.
const (
	exitPass         = 0
	exitFail         = 1
	exitNotCompleted = 2
	exitIncomplete   = 3
)

// refuse reports why the run could not start.
func refuse(stderr io.Writer, cmd string, err error) int {
	_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", cmd, err)
	return exitNotCompleted
}

// unsaved reports output that could not be written after the meter was read.
func unsaved(stderr io.Writer, cmd string, err error) int {
	return refuse(stderr, cmd, fmt.Errorf("the report could not be saved, so the check was not completed: %w", err))
}

// executableDir is replaced by tests that lay out an install folder.
var executableDir = exeDir

// installedFiles are the site config and templates of the installation this
// program belongs to: next to the program (source layout), or beside its bin
// folder (the installer's layout, <root>\bin, <root>\config, <root>\templates).
func installedFiles(dir string) []string {
	var out []string
	for _, base := range []string{dir, filepath.Dir(dir)} {
		path := defaultConfigPath(base)
		out = append(out, path)
		out = append(out, yamlFiles(filepath.Join(base, "templates"))...)
		if cfg, err := config.Load(path); err == nil {
			out = append(out, yamlFiles(cfg.TemplatesDir)...)
		}
	}
	return out
}

func yamlFiles(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range entries {
		if strings.EqualFold(filepath.Ext(e.Name()), ".yaml") {
			out = append(out, filepath.Join(dir, e.Name()))
		}
	}
	return out
}

// installRoots are the install folders (the installer's layout) this run knows
// of: the one the program is in, the one the config is in, and the standard
// one. A folder counts only with both bin and secrets in it, so a developer's
// checkout is none.
func installRoots(exe, cfgPath string) []string {
	candidates := []string{filepath.Dir(exe)}
	if cfgPath != "" {
		if abs, err := filepath.Abs(cfgPath); err == nil {
			candidates = append(candidates, filepath.Dir(filepath.Dir(abs)))
		}
	}
	if pd := os.Getenv("ProgramData"); pd != "" {
		candidates = append(candidates, filepath.Join(pd, "QtecEMS"))
	}
	isDir := func(p string) bool {
		s, err := os.Stat(p)
		return err == nil && s.IsDir()
	}
	var out []string
	for _, c := range candidates {
		if isDir(filepath.Join(c, "bin")) && isDir(filepath.Join(c, "secrets")) {
			out = append(out, c)
		}
	}
	return out
}

// checkOutsideInstall refuses an output in an install's program, config,
// secret, data or log folder: the service's settings, password and unsent
// readings are there. Files are compared by identity, not by name, so another
// spelling, "..", a short name, a junction or a hard link is refused too.
func checkOutsideInstall(roots []string, outputs ...string) error {
	var held []os.FileInfo
	var collect func(path string)
	collect = func(path string) {
		info, err := os.Stat(path)
		if err != nil {
			return
		}
		held = append(held, info)
		if !info.IsDir() {
			return
		}
		entries, err := os.ReadDir(path)
		if err != nil {
			return
		}
		for _, e := range entries {
			// A link inside these folders is not followed (no loops).
			if e.Type()&(os.ModeSymlink|os.ModeIrregular) == 0 {
				collect(filepath.Join(path, e.Name()))
			}
		}
	}
	for _, root := range roots {
		for _, sub := range []string{"bin", "config", "secrets", "data", "logs"} {
			collect(filepath.Join(root, sub))
		}
	}
	if len(held) == 0 {
		return nil
	}
	for _, out := range outputs {
		if out == "" {
			continue
		}
		p, err := filepath.Abs(out)
		if err != nil {
			return fmt.Errorf("%s: %w", out, err)
		}
		// The file itself, then every folder above it.
		for {
			if info, err := os.Stat(p); err == nil {
				for _, h := range held {
					if os.SameFile(info, h) {
						return fmt.Errorf("%s is inside the installed program's folders (bin, config, secrets, data, logs); save the report somewhere else", out)
					}
				}
			}
			parent := filepath.Dir(p)
			if parent == p {
				break
			}
			p = parent
		}
	}
	return nil
}

// checkNotInUse refuses an output path that is one of the files the run reads
// its settings from, under any spelling of the name.
func checkNotInUse(inUse []string, outputs ...string) error {
	for _, out := range outputs {
		if out == "" {
			continue
		}
		for _, in := range inUse {
			if sameFile(out, in) {
				return fmt.Errorf("%s is the site config or template in use; give the output a different name", out)
			}
		}
	}
	return nil
}

func sameFile(a, b string) bool {
	x, errA := filepath.Abs(a)
	y, errB := filepath.Abs(b)
	if errA == nil && errB == nil && (x == y || (runtime.GOOS == "windows" && strings.EqualFold(x, y))) {
		return true
	}
	sa, errA := os.Stat(a)
	sb, errB := os.Stat(b)
	return errA == nil && errB == nil && os.SameFile(sa, sb)
}

// checkDistinctOutputs refuses one path for two outputs: the second write would
// overwrite the first.
func checkDistinctOutputs(paths ...string) error {
	seen := map[string]string{}
	for _, p := range paths {
		if p == "" {
			continue
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			return err
		}
		key := filepath.Clean(abs)
		if runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		if prev, ok := seen[key]; ok {
			return fmt.Errorf("%s and %s are the same file; use a different name for each output", prev, p)
		}
		seen[key] = p
	}
	return nil
}

// checkWritable makes sure path can be written ("" = no file). An existing
// file is refused unless force is set. It never leaves a file behind: a file it
// had to create to test the folder is removed again, so a failed run does not
// block the retry.
func checkWritable(path string, force bool) error {
	if path == "" {
		return nil
	}
	if _, err := os.Stat(path); err == nil {
		if !force {
			return fmt.Errorf("%s already exists; use -force to overwrite it", path)
		}
		fh, err := os.OpenFile(path, os.O_WRONLY, 0)
		if err != nil {
			return err
		}
		return fh.Close()
	}
	fh, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		return err
	}
	if err := fh.Close(); err != nil {
		return err
	}
	return os.Remove(path)
}

// writeFile writes path with write, safely (owner F5). It writes a temporary
// file in the same folder and then replaces path with it, so an old file at
// path stays untouched when the write, the close or the replace fails; the
// temporary file is removed on every failure.
func writeFile(path string, write func(io.Writer) error) error {
	fh, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := fh.Name()
	if err := write(fh); err != nil {
		_ = fh.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := fh.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	_ = os.Chmod(tmp, 0o644) // CreateTemp makes it private; a report is an ordinary file
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func goos() string   { return runtime.GOOS }
func goarch() string { return runtime.GOARCH }
