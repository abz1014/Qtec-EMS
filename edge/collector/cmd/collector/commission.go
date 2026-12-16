package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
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
Stop the collector service first when the meter is on a serial line: a COM port
or a single-connection gateway cannot be shared.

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

commission flags:
  -samples N        read every point N times (default 1)
  -interval D       pause between samples (default 1s)
  -out FILE         write the Markdown report to FILE (default: print it)
  -csv FILE         also write one CSV row per point per sample

Output files (-out, -csv, -json) are overwritten if they exist; they are checked before the meter is read.
Exit code: 0 every read succeeded; 1 a read failed (a block that needs splitting counts) or the run could
not start (bad config, bad flag value, unwritable file); 2 only when the command line cannot be parsed.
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
	switch name {
	case "dump":
		fs.IntVar(&f.fc, "fc", 3, "")
		fs.IntVar(&f.start, "start", 0, "")
		fs.IntVar(&f.count, "count", 0, "")
		fs.StringVar(&f.block, "block", "", "")
		fs.StringVar(&f.addressing, "addressing", "", "")
		fs.StringVar(&f.jsonPath, "json", "", "")
	case "commission":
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
		return 1
	}
	// Check the output files before the meter is read, so a typo in a path
	// does not waste a run on site.
	for _, p := range []string{f.out, f.csvPath, f.jsonPath} {
		if err := checkWritable(p); err != nil {
			_, _ = fmt.Fprintf(stderr, "collector %s: cannot write output file: %v\n", name, err)
			return 1
		}
	}
	reader, err := driver.New(tgt.opts)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", name, err)
		return 1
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
		DeviceID: t.facts.DeviceID, DeviceName: t.facts.DeviceName,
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
			return fail(stderr, "dump", errors.New("-block needs a template"))
		}
		b := t.tpl.Block(f.block)
		if b == nil {
			return fail(stderr, "dump", fmt.Errorf("template %s has no block %q", t.tpl.Template, f.block))
		}
		if set["fc"] || set["start"] || set["count"] {
			return fail(stderr, "dump", errors.New("-block cannot be combined with -fc, -start or -count"))
		}
		fcNum, req.Start, req.Count = b.Function, b.Start, b.Count
	}
	if f.addressing != "" {
		req.Addressing = config.Addressing(f.addressing)
	}
	if req.Addressing == "" {
		return fail(stderr, "dump", errors.New("-addressing one_based|zero_based is required when there is no template"))
	}
	if req.Count == 0 {
		return fail(stderr, "dump", errors.New("say how many registers: -count N (or -block NAME)"))
	}
	fc, err := driver.ParseFunctionCode(fcNum)
	if err != nil {
		return fail(stderr, "dump", err)
	}
	req.FC = fc

	res, err := commission.Dump(ctx, q, t.tpl, req)
	if err != nil {
		return fail(stderr, "dump", err)
	}
	res.Device = t.facts.DeviceID
	if err := res.WriteTable(stdout); err != nil {
		return fail(stderr, "dump", err)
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
			return fail(stderr, "dump", err)
		}
		_, _ = fmt.Fprintf(stdout, "\nCSV written to %s\n", f.csvPath)
	}
	if f.jsonPath != "" {
		if err := writeFile(f.jsonPath, res.WriteJSON); err != nil {
			return fail(stderr, "dump", err)
		}
		_, _ = fmt.Fprintf(stdout, "JSON written to %s\n", f.jsonPath)
	}
	return code
}

func runCommission(ctx context.Context, q *commission.Requester, t target, f probeFlags, stdout, stderr io.Writer) int {
	if t.tpl == nil {
		return fail(stderr, "commission", errors.New("a template is needed (-device from the config, or -template-file)"))
	}
	if f.samples < 1 {
		return fail(stderr, "commission", errors.New("-samples must be at least 1"))
	}
	rep, err := commission.Commission(ctx, q, t.tpl, t.facts)
	if err != nil {
		return fail(stderr, "commission", err)
	}
	if f.out != "" {
		err = writeFile(f.out, rep.WriteMarkdown)
		if err != nil {
			return fail(stderr, "commission", err)
		}
		_, _ = fmt.Fprintf(stdout, "Commissioning report written to %s (%d point(s), %d request(s), %d retries)\n",
			f.out, len(rep.Points), rep.Stats.Attempts, rep.Stats.RetriesUsed)
	} else if err := rep.WriteMarkdown(stdout); err != nil {
		return fail(stderr, "commission", err)
	}
	if f.csvPath != "" {
		if err := writeFile(f.csvPath, rep.WriteCSV); err != nil {
			return fail(stderr, "commission", err)
		}
		_, _ = fmt.Fprintf(stdout, "CSV written to %s\n", f.csvPath)
	}
	if rep.AllReadsOK() {
		return 0
	}
	return 1
}

func fail(stderr io.Writer, cmd string, err error) int {
	_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", cmd, err)
	return 1
}

// checkWritable makes sure path can be created or overwritten ("" = no file).
// It does not truncate an existing file.
func checkWritable(path string) error {
	if path == "" {
		return nil
	}
	fh, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE, 0o666)
	if err != nil {
		return err
	}
	return fh.Close()
}

func writeFile(path string, write func(io.Writer) error) error {
	fh, err := os.Create(path)
	if err != nil {
		return err
	}
	if err := write(fh); err != nil {
		_ = fh.Close()
		return err
	}
	return fh.Close()
}

func goos() string   { return runtime.GOOS }
func goarch() string { return runtime.GOARCH }
