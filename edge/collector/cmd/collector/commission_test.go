package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/commission"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/rtubridge"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

// bench is an emssim-style simulator (unit 10, PM5500 values) reachable over
// Modbus TCP and, through the RTU bridge, over RTU framing on TCP.
type bench struct {
	sim    *simserver.Server
	bridge *rtubridge.Bridge
	cfg    string
	dir    string
}

func newBench(t *testing.T) *bench {
	t.Helper()
	sim, err := simserver.Start("127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(sim.Stop)
	simserver.LoadPM5500Defaults(sim, 10)
	br, err := rtubridge.Start("127.0.0.1:0", sim.Addr())
	require.NoError(t, err)
	t.Cleanup(br.Close)

	tplDir, err := filepath.Abs(filepath.Join("..", "..", "templates"))
	require.NoError(t, err)
	host := func(a string) (string, string) {
		h, p, _ := strings.Cut(a, ":")
		return h, p
	}
	th, tp := host(sim.Addr())
	rh, rp := host(br.Addr())
	dir := t.TempDir()
	cfg := fmt.Sprintf(`site: {id: bench, name: Bench, timezone: UTC}
database: {host: localhost, port: 5432, name: x, user: ems, password_env: EMS_DB_PASSWORD, sslmode: disable}
templates_dir: %q
buffer: {path: ./data/buffer.db}
connections:
  - {id: sim-tcp, type: modbus_tcp, host: %s, port: %s, timeout: 300ms, retries: 1, inter_request_delay: 1ms}
  - {id: sim-rtu, type: modbus_rtu_over_tcp, host: %s, port: %s, timeout: 300ms, retries: 1, inter_request_delay: 1ms}
devices:
  - {id: mtr-tcp, name: Meter TCP, connection: sim-tcp, unit_id: 10, template: schneider_pm5500}
  - {id: mtr-rtu, name: Meter RTU, connection: sim-rtu, unit_id: 10, template: schneider_pm5500}
`, filepath.ToSlash(tplDir), th, tp, rh, rp)
	path := filepath.Join(dir, "site.yaml")
	require.NoError(t, os.WriteFile(path, []byte(cfg), 0o600))
	return &bench{sim: sim, bridge: br, cfg: path, dir: dir}
}

func (b *bench) run(args ...string) (int, string, string) {
	var out, errb bytes.Buffer
	code := run(args, &out, &errb)
	return code, out.String(), errb.String()
}

var devices = []string{"mtr-tcp", "mtr-rtu"}

func TestCommissionEndToEnd(t *testing.T) {
	b := newBench(t)
	for _, dev := range devices {
		t.Run(dev, func(t *testing.T) {
			csvPath := filepath.Join(b.dir, dev+".csv")
			mdPath := filepath.Join(b.dir, dev+".md")
			code, out, errs := b.run("commission", "-config", b.cfg, "-device", dev, "-out", mdPath, "-csv", csvPath)
			require.Equal(t, 3, code, errs+out+" (no site inputs given and no per-phase PF: INCOMPLETE is not a pass)")
			assert.Contains(t, out, "Result: INCOMPLETE")
			assert.Contains(t, out, "Commissioning report written to")
			md, err := os.ReadFile(mdPath)
			require.NoError(t, err)
			s := string(md)
			assert.Contains(t, s, "Read OK in every sample: 43")
			assert.Contains(t, s, "| i_a | 3000 | 4120 ")
			assert.Contains(t, s, "| p_total |")
			assert.Contains(t, s, "Retries used | 0")
			assert.Contains(t, s, "Unit id | 10")
			c, err := os.ReadFile(csvPath)
			require.NoError(t, err)
			assert.Equal(t, 44, strings.Count(string(c), "\n"))
		})
	}
	assert.Zero(t, b.sim.WriteAttempts())
	assert.Zero(t, b.bridge.WriteAttempts())
}

func TestCommissionSamples(t *testing.T) {
	b := newBench(t)
	code, out, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-samples", "2", "-interval", "10ms")
	require.Equal(t, 3, code, errs)
	assert.Contains(t, out, "Result: INCOMPLETE")
	assert.Contains(t, out, "Samples per point | 2 (interval 10ms)")
	assert.Contains(t, out, "| ok | good | 2/2 |")
}

func TestCommissionExceptionResponse(t *testing.T) {
	b := newBench(t)
	b.sim.RejectRange(10, 3060, 3061) // p_total
	for _, dev := range devices {
		code, out, _ := b.run("commission", "-config", b.cfg, "-device", dev)
		assert.Equal(t, 1, code, dev)
		assert.Contains(t, out, "| p_total | 3060 | - | - | - | kW |  | INFO | - | 1 | exception 0x02 (illegal data address) | - | 0/1 | ")
		assert.Contains(t, out, "Read failed (any sample): 1")
		assert.Contains(t, out, "Block reads failed: 1 of 5 (basic: exception 0x02")
		assert.Contains(t, out, "| basic | 3 | 3000 | 112 | exception 0x02 (illegal data address) |")
		assert.Contains(t, out, "exception 2,", "exceptions are counted")
	}
}

func TestCommissionTimeout(t *testing.T) {
	b := newBench(t)
	b.sim.SetUnitMode(10, simserver.Silent)
	b.sim.SetSilentDuration(600 * time.Millisecond)
	code, out, _ := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-timeout", "100ms", "-retries", "1", "-max-comm-failures", "2")
	assert.Equal(t, 1, code)
	assert.Contains(t, out, "| timeout |")
	assert.Contains(t, out, "Stopped early after 2 communication failures")
	assert.Contains(t, out, "| skipped |")
	assert.Contains(t, out, "Retries used | 2")
	assert.Contains(t, out, "no answer received")

	// rtu-over-tcp: a gateway that swallows requests.
	b.sim.SetUnitMode(10, simserver.Normal)
	b.bridge.SetSilent(true)
	code, out, _ = b.run("commission", "-config", b.cfg, "-device", "mtr-rtu", "-timeout", "100ms", "-retries", "0", "-max-comm-failures", "1")
	assert.Equal(t, 1, code)
	assert.Contains(t, out, "timeout 1,")
	assert.Contains(t, out, "Stopped early after 1 communication failures")
}

func TestCommissionBadValuesAreReportedAndJudged(t *testing.T) {
	b := newBench(t)
	b.sim.SetRaw(10, 3028, 0xFFC0, 0x0000) // v_an: NaN sentinel
	b.sim.SetFloat32(10, 3110, 120)        // freq: outside the template's own range
	code, out, _ := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp")
	assert.Equal(t, 1, code, "all reads worked, but 120 Hz is outside the 49.5..50.5 Hz limit")
	assert.Contains(t, out, "Result: FAIL")
	assert.Contains(t, out, "| v_an | 3028 | FFC0 0000 |")
	assert.Contains(t, out, "bad_value")
	assert.Contains(t, out, "outside the template's own range [42 .. 70]")
	assert.Contains(t, out, "decoder says not good (sentinel, NaN, or outside the template's own range): 2")
}

func TestDumpEndToEnd(t *testing.T) {
	b := newBench(t)
	for _, dev := range devices {
		t.Run(dev, func(t *testing.T) {
			csvPath := filepath.Join(b.dir, dev+"-dump.csv")
			jsonPath := filepath.Join(b.dir, dev+"-dump.json")
			code, out, errs := b.run("dump", "-config", b.cfg, "-device", dev, "-start", "3000", "-count", "6", "-csv", csvPath, "-json", jsonPath)
			require.Equal(t, 0, code, errs+out)
			assert.Contains(t, out, "3000  2999  0x4120  16672  i_a (word 1/2)")
			assert.NotContains(t, out, "\n3006 ", "a register outside the range must not appear")
			c, _ := os.ReadFile(csvPath)
			assert.Equal(t, 7, strings.Count(string(c), "\n"))
			j, _ := os.ReadFile(jsonPath)
			assert.Contains(t, string(j), `"point": "i_a (word 1/2)"`)
		})
	}
}

func TestDumpExceptionAndTimeout(t *testing.T) {
	b := newBench(t)
	b.sim.RejectRange(10, 3004, 3005)
	for _, dev := range devices {
		code, out, _ := b.run("dump", "-config", b.cfg, "-device", dev, "-start", "3002", "-count", "6")
		assert.Equal(t, 1, code, dev)
		assert.Contains(t, out, "3004  3003  ----    -")
		assert.Contains(t, out, "exception 0x02 (illegal data address)")
		assert.Contains(t, out, "3006  3005  0x3F00", "readable registers around the gap are still read")
	}
	b.sim.ClearRejects(10)

	b.sim.SetUnitMode(10, simserver.Silent)
	b.sim.SetSilentDuration(500 * time.Millisecond)
	code, out, _ := b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "3000", "-count", "4", "-timeout", "100ms", "-retries", "1")
	assert.Equal(t, 1, code)
	assert.Contains(t, out, "timeout")
	assert.Contains(t, out, "retries used 1")
	b.sim.SetUnitMode(10, simserver.Normal)

	b.bridge.SetSilent(true)
	code, out, _ = b.run("dump", "-config", b.cfg, "-device", "mtr-rtu", "-start", "3000", "-count", "4", "-timeout", "100ms", "-retries", "0")
	assert.Equal(t, 1, code)
	assert.Contains(t, out, "timeout")
}

func TestDumpBlockAndDirectFlags(t *testing.T) {
	b := newBench(t)
	code, out, errs := b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-block", "demand")
	require.Equal(t, 0, code, errs)
	assert.Contains(t, out, "p_dmd_present (word 1/2)")

	// Direct mode, no config; input registers need no template when -addressing is given.
	host, port, _ := strings.Cut(b.sim.Addr(), ":")
	code, out, errs = b.run("dump", "-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10",
		"-fc", "4", "-start", "0", "-count", "2", "-addressing", "zero_based")
	require.Equal(t, 0, code, errs)
	assert.Contains(t, out, "function 4")
	assert.Contains(t, out, "0    0     0x0000")

	tpl := filepath.Join("..", "..", "templates", "schneider_pm5500.yaml")
	code, out, errs = b.run("commission", "-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10", "-template-file", tpl)
	require.Equal(t, 3, code, errs)
	assert.Contains(t, out, "Result: INCOMPLETE")
	assert.Contains(t, out, "direct-unit-10")
	assert.Zero(t, b.sim.WriteAttempts())
}

func TestProbeUsageErrors(t *testing.T) {
	b := newBench(t)
	for name, args := range map[string][]string{
		"no meter":               {"dump", "-start", "1", "-count", "1"},
		"write function code":    {"dump", "-config", b.cfg, "-device", "mtr-tcp", "-fc", "6", "-start", "1", "-count", "1"},
		"write function code 16": {"dump", "-config", b.cfg, "-device", "mtr-tcp", "-fc", "16", "-start", "1", "-count", "1"},
		"no count":               {"dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "1"},
		"unknown device":         {"commission", "-config", b.cfg, "-device", "nope"},
		"device plus host":       {"dump", "-config", b.cfg, "-device", "mtr-tcp", "-host", "127.0.0.1", "-start", "1", "-count", "1"},
		"no addressing":          {"dump", "-type", "modbus_tcp", "-host", "127.0.0.1", "-port", "502", "-unit", "1", "-start", "1", "-count", "1"},
		"block and count":        {"dump", "-config", b.cfg, "-device", "mtr-tcp", "-block", "basic", "-count", "3"},
		"missing config":         {"commission", "-config", filepath.Join(b.dir, "none.yaml"), "-device", "mtr-tcp"},
		"commission no template": {"commission", "-type", "modbus_tcp", "-host", "127.0.0.1", "-port", "502", "-unit", "1"},
	} {
		code, _, errs := b.run(args...)
		assert.Equal(t, 2, code, name)
		assert.NotEmpty(t, errs, name)
	}
	code, _, errs := b.run("dump", "-nope")
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "Usage:")
	code, out, _ := b.run("commission", "-h")
	assert.Equal(t, 0, code)
	assert.Contains(t, out, "never write to a meter")
	assert.Zero(t, b.sim.WriteAttempts())
}

func TestFlagsAndOutputChecks(t *testing.T) {
	b := newBench(t)
	for name, args := range map[string][]string{
		"negative interval": {"commission", "-config", b.cfg, "-device", "mtr-tcp", "-interval", "-1s"},
		"negative retries":  {"commission", "-config", b.cfg, "-device", "mtr-tcp", "-retries", "-1"},
		"negative delay":    {"dump", "-config", b.cfg, "-device", "mtr-tcp", "-inter-request-delay", "-5ms", "-start", "1", "-count", "1"},
		"negative timeout":  {"dump", "-config", b.cfg, "-device", "mtr-tcp", "-timeout", "-5ms", "-start", "1", "-count", "1"},
	} {
		code, _, errs := b.run(args...)
		assert.Equal(t, 2, code, name)
		assert.Contains(t, errs, "must be 0 or more", name)
	}
	// Unwritable output: refused before any request reaches the meter.
	bad := filepath.Join(b.dir, "no-such-folder", "r.md")
	b.sim.ResetRequests()
	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", bad)
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "cannot write output file")
	code, _, _ = b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "3000", "-count", "2", "-json", bad)
	assert.Equal(t, 2, code)
	assert.Empty(t, b.sim.Requests())
}

func TestStopReasonKeptWhenConnectionRefused(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	host, port, _ := strings.Cut(ln.Addr().String(), ":")
	require.NoError(t, ln.Close()) // nothing listens there now
	tpl := filepath.Join("..", "..", "templates", "schneider_pm5500.yaml")
	var out, errb bytes.Buffer
	code := run([]string{"commission", "-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10", "-template-file", tpl,
		"-timeout", "200ms", "-retries", "0", "-max-comm-failures", "2"}, &out, &errb)
	assert.Equal(t, 1, code)
	assert.Contains(t, out.String(), "Last failure: connection_error")
	out.Reset()
	code = run([]string{"dump", "-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10", "-template-file", tpl,
		"-start", "3000", "-count", "300", "-timeout", "200ms", "-retries", "0", "-max-comm-failures", "1"}, &out, &errb)
	assert.Equal(t, 1, code)
	assert.Contains(t, out.String(), "Last failure: connection_error")
}

func TestAbsentUnitStopsEarlyOnGatewayException(t *testing.T) {
	b := newBench(t)
	// Unit 99 is not simulated: the simulator answers exception 0x0B.
	code, out, _ := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-unit", "99")
	assert.Equal(t, 1, code)
	assert.Contains(t, out, "Stopped early after 3 communication failures")
	assert.Less(t, len(b.sim.Requests()), 10)
}

func TestCommissionRefusesWhileServiceRuns(t *testing.T) {
	b := newBench(t)
	collectorServiceRunning = func() (bool, error) { return true, nil }
	t.Cleanup(func() { collectorServiceRunning = func() (bool, error) { return false, nil } })
	for _, cmd := range [][]string{
		{"commission", "-config", b.cfg, "-device", "mtr-tcp"},
		{"dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "3000", "-count", "2"},
	} {
		code, out, errs := b.run(cmd...)
		assert.Equal(t, 2, code, cmd[0])
		assert.Contains(t, errs, "service is running", cmd[0])
		assert.Empty(t, out, "nothing is read or printed")
	}
}

func TestOutputFilesNeedForceToOverwrite(t *testing.T) {
	b := newBench(t)
	out := filepath.Join(b.dir, "r.md")
	require.NoError(t, os.WriteFile(out, []byte("old"), 0o600))
	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", out)
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "already exists; use -force")
	got, _ := os.ReadFile(out)
	assert.Equal(t, "old", string(got), "the file is untouched")
	code, _, errs = b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", out, "-force")
	assert.Contains(t, []int{1, 3}, code, errs)
	got, _ = os.ReadFile(out)
	assert.Contains(t, string(got), "# Commissioning report")
}

func TestCommissionJSONAndLimitFlags(t *testing.T) {
	b := newBench(t)
	js := filepath.Join(b.dir, "r.json")
	code, out, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-json", js,
		"-nominal-voltage", "230", "-feeder", "importing", "-engineer", "E", "-engineer-role", "Site engineer",
		"-client-rep", "C", "-client-rep-role", "Plant manager")
	require.Contains(t, []int{1, 3}, code, errs)
	assert.Contains(t, out, "Result: ")
	j, err := os.ReadFile(js)
	require.NoError(t, err)
	assert.Contains(t, string(j), `"nominalVoltageLN": 230`)
	assert.Contains(t, string(j), `"feeder": "importing"`)
	assert.Contains(t, string(j), `"clientRep": "C"`)
	assert.Contains(t, string(j), `"clientRepRole": "Plant manager"`)

	code, _, errs = b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-feeder", "exporting")
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "-feeder must be")
	code, _, errs = b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-nominal-voltage", "-5")
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "positive number of volts")
}

func TestDumpLimit(t *testing.T) {
	b := newBench(t)
	code, _, errs := b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "1", "-count", "2001")
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "at most 2000")
}

// A run that fails on its arguments must not leave an empty output file that
// blocks the retry.
func TestFailedRunLeavesNoFileAndRetryWorks(t *testing.T) {
	b := newBench(t)
	csvOut := filepath.Join(b.dir, "d.csv")
	code, _, errs := b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "1", "-count", "2001", "-csv", csvOut)
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "at most 2000")
	_, err := os.Stat(csvOut)
	assert.True(t, os.IsNotExist(err), "no file left behind")
	code, _, errs = b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "3000", "-count", "2", "-csv", csvOut)
	assert.Equal(t, 0, code, errs)

	md := filepath.Join(b.dir, "c.md")
	code, _, errs = b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-samples", "0", "-out", md)
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "-samples must be at least 1")
	_, err = os.Stat(md)
	assert.True(t, os.IsNotExist(err), "no file left behind")
	code, _, errs = b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", md)
	assert.Contains(t, []int{1, 3}, code, errs)
	_, err = os.Stat(md)
	assert.NoError(t, err)
}

// F4: an unreadable service state refuses, unless the override flag is given.
func TestServiceStatusErrorRefusesUnlessConfirmed(t *testing.T) {
	b := newBench(t)
	collectorServiceRunning = func() (bool, error) { return false, fmt.Errorf("access denied") }
	t.Cleanup(func() { collectorServiceRunning = func() (bool, error) { return false, nil } })
	for _, cmd := range [][]string{
		{"dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "3000", "-count", "2"},
		{"commission", "-config", b.cfg, "-device", "mtr-tcp"},
	} {
		code, out, errs := b.run(cmd...)
		assert.Equal(t, 2, code, cmd[0])
		assert.Contains(t, errs, "could not check whether", cmd[0])
		assert.Contains(t, errs, "access denied", cmd[0])
		assert.Contains(t, errs, "--collector-stopped-confirmed", cmd[0])
		assert.Empty(t, out, "nothing is read or printed")
	}
	assert.Empty(t, b.sim.Requests(), "no request reached the meter")

	// With the override the command runs (double or single dash).
	for _, flag := range []string{"--collector-stopped-confirmed", "-collector-stopped-confirmed"} {
		code, _, errs := b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "3000", "-count", "2", flag)
		assert.Equal(t, 0, code, errs)
		assert.Contains(t, errs, "continuing because --collector-stopped-confirmed was given")
	}

	// The override never lets a running service through.
	collectorServiceRunning = func() (bool, error) { return true, nil }
	code, out, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "--collector-stopped-confirmed")
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "service is running")
	assert.Empty(t, out)
}

// The flag is documented in --help.
func TestHelpDocumentsTheOverrideFlag(t *testing.T) {
	b := newBench(t)
	code, out, _ := b.run("commission", "--help")
	assert.Equal(t, 0, code)
	assert.Contains(t, out, "--collector-stopped-confirmed")
	assert.Contains(t, out, "-engineer-role")
	assert.Contains(t, out, "INCOMPLETE")
}

// F6: a sign-off name needs a role, and a role needs a name.
func TestSignoffNeedsNameAndRole(t *testing.T) {
	b := newBench(t)
	md := filepath.Join(b.dir, "so.md")
	for _, c := range []struct {
		args []string
		want string
	}{
		{[]string{"-engineer", "E. Engineer"}, "-engineer-role"},
		{[]string{"-client-rep", "C. Client"}, "-client-rep-role"},
		{[]string{"-engineer-role", "Site engineer"}, "needs a name"},
		{[]string{"-engineer", "  ", "-engineer-role", "Site engineer"}, "needs a name"},
		{[]string{"-engineer", "E", "-engineer-role", " "}, "needs a role"},
	} {
		args := append([]string{"commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", md}, c.args...)
		code, out, errs := b.run(args...)
		assert.Equal(t, 2, code, c.args)
		assert.Contains(t, errs, c.want, c.args)
		assert.Empty(t, out)
		_, err := os.Stat(md)
		assert.True(t, os.IsNotExist(err), "nothing written")
	}
	assert.Empty(t, b.sim.Requests(), "refused before the meter is read")

	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", md,
		"-engineer", "E. Engineer", "-engineer-role", "Commissioning engineer")
	assert.Equal(t, 3, code, errs) // INCOMPLETE, not a refusal
	got, err := os.ReadFile(md)
	require.NoError(t, err)
	assert.Contains(t, string(got), "| Engineer: Commissioning engineer | E. Engineer |")
	assert.Contains(t, string(got), "| Client representative |  |")
}

func TestOutputsMustDiffer(t *testing.T) {
	b := newBench(t)
	same := filepath.Join(b.dir, "same.out")
	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", same, "-json", same)
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "are the same file")
	code, _, errs = b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-start", "3000", "-count", "2", "-csv", same, "-json", same)
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "are the same file")
	_, err := os.Stat(same)
	assert.True(t, os.IsNotExist(err))
}

// A run that fails AFTER the output files passed the check (an unknown block)
// must not leave the empty files the check had to create, so the retry works.
func TestRunFailingAfterFileCheckLeavesNothing(t *testing.T) {
	b := newBench(t)
	csvOut := filepath.Join(b.dir, "late.csv")
	code, _, errs := b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-block", "nosuchblock", "-csv", csvOut)
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "no block")
	_, err := os.Stat(csvOut)
	assert.True(t, os.IsNotExist(err), "the check must not leave the file behind")
	code, _, errs = b.run("dump", "-config", b.cfg, "-device", "mtr-tcp", "-block", "demand", "-csv", csvOut)
	assert.Equal(t, 0, code, errs)
}

func TestCheckWritableCleansUpAndKeepsExisting(t *testing.T) {
	dir := t.TempDir()
	fresh := filepath.Join(dir, "new.txt")
	require.NoError(t, checkWritable(fresh, false))
	_, err := os.Stat(fresh)
	assert.True(t, os.IsNotExist(err), "a file created by the check is removed again")
	old := filepath.Join(dir, "old.txt")
	require.NoError(t, os.WriteFile(old, []byte("keep"), 0o600))
	require.NoError(t, checkWritable(old, true))
	got, _ := os.ReadFile(old)
	assert.Equal(t, "keep", string(got), "an existing file is not truncated")
	assert.Error(t, checkWritable(old, false))
	assert.Error(t, checkWritable(filepath.Join(dir, "no-such-dir", "x"), false))
}

// A write that fails half way must not leave the partial file.
func TestWriteFileRemovesPartialFileOnFailure(t *testing.T) {
	p := filepath.Join(t.TempDir(), "partial.md")
	boom := fmt.Errorf("disk full")
	err := writeFile(p, func(w io.Writer) error {
		_, _ = w.Write([]byte("half a report"))
		return boom
	})
	assert.ErrorIs(t, err, boom)
	_, statErr := os.Stat(p)
	assert.True(t, os.IsNotExist(statErr), "the partial file is removed")

	require.NoError(t, writeFile(p, func(w io.Writer) error { _, err := w.Write([]byte("whole")); return err }))
	got, _ := os.ReadFile(p)
	assert.Equal(t, "whole", string(got))
}

// A bad second output path must not leave the first (-out) behind, empty.
func TestBadOtherOutputLeavesNoEmptyOutFile(t *testing.T) {
	b := newBench(t)
	md := filepath.Join(b.dir, "good.md")
	bad := filepath.Join(b.dir, "no-such-dir", "x.csv")
	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", md, "-csv", bad)
	assert.Equal(t, 2, code)
	assert.Contains(t, errs, "cannot write output file")
	_, err := os.Stat(md)
	assert.True(t, os.IsNotExist(err), "no empty -out file is left")
	assert.Zero(t, len(b.sim.Requests()), "the meter was not read")
}

func TestCheckDistinctOutputsComparesCaseOnWindowsOnly(t *testing.T) {
	dir := t.TempDir()
	err := checkDistinctOutputs(filepath.Join(dir, "R.csv"), filepath.Join(dir, "r.CSV"))
	if runtime.GOOS == "windows" {
		assert.ErrorContains(t, err, "are the same file")
	} else {
		assert.NoError(t, err)
	}
	assert.NoError(t, checkDistinctOutputs(filepath.Join(dir, "a.csv"), filepath.Join(dir, "b.csv"), ""))
	assert.ErrorContains(t, checkDistinctOutputs(filepath.Join(dir, "a.csv"), filepath.Join(dir, ".", "a.csv")), "are the same file")
}

// F5: with -force, a failing write keeps the old file and leaves no temporary file.
func TestForceKeepsOldFileWhenTheWriteFails(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "report.md")
	require.NoError(t, os.WriteFile(path, []byte("old report"), 0o600))
	err := writeFile(path, func(w io.Writer) error {
		_, _ = io.WriteString(w, "half of the new")
		return fmt.Errorf("disk full")
	})
	require.Error(t, err)
	got, rerr := os.ReadFile(path)
	require.NoError(t, rerr)
	assert.Equal(t, "old report", string(got), "the old file is untouched")
	entries, _ := os.ReadDir(dir)
	assert.Len(t, entries, 1, "the temporary file is removed")

	// The replace itself fails (the target is a folder): same promise.
	sub := filepath.Join(dir, "asfolder")
	require.NoError(t, os.Mkdir(sub, 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(sub, "keep.txt"), []byte("x"), 0o600))
	require.Error(t, writeFile(sub, func(w io.Writer) error { _, err := io.WriteString(w, "new"); return err }))
	entries, _ = os.ReadDir(dir)
	assert.Len(t, entries, 2, "no temporary file left")

	// A good write replaces the old file completely.
	require.NoError(t, writeFile(path, func(w io.Writer) error { _, err := io.WriteString(w, "new"); return err }))
	got, _ = os.ReadFile(path)
	assert.Equal(t, "new", string(got))
	entries, _ = os.ReadDir(dir)
	assert.Len(t, entries, 2)
}

// F5 end to end: a command run with -force whose writing fails keeps the old file.
func TestForceRunKeepsOldReportWhenReportWriteFails(t *testing.T) {
	b := newBench(t)
	md := filepath.Join(b.dir, "r.md")
	js := filepath.Join(b.dir, "r.json")
	require.NoError(t, os.WriteFile(md, []byte("old md"), 0o600))
	require.NoError(t, os.Mkdir(js, 0o700)) // the JSON target cannot be replaced
	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", md, "-json", js, "-force")
	assert.Equal(t, 2, code)
	assert.NotEmpty(t, errs)
	info, err := os.Stat(js)
	require.NoError(t, err)
	assert.True(t, info.IsDir(), "the target that could not be replaced is untouched")
	entries, _ := os.ReadDir(b.dir)
	for _, e := range entries {
		assert.NotContains(t, e.Name(), ".tmp-", "no temporary file left")
	}
}

// Answer 9: 0 PASS, 1 FAIL, 2 usage error, 3 INCOMPLETE. The PASS run needs a
// template with the identity and per-phase PF registers the PM5500 one lacks;
// the addresses here are the simulator's, not real ones.
func TestCommissionExitCodes(t *testing.T) {
	b := newBench(t)
	src, err := os.ReadFile(filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	require.NoError(t, err)
	text := strings.ReplaceAll(string(src), "\r\n", "\n")
	i := strings.Index(text, "  - {key: p_a,")
	require.Positive(t, i)
	pf := ""
	for n, k := range []string{"pf_a", "pf_b", "pf_c"} {
		addr := 3078 + 2*n
		pf += fmt.Sprintf("  - {key: %s, block: basic, addr: %d, type: float32, unit: \"\"}\n", k, addr)
		b.sim.SetFloat32(10, uint16(addr), 0.95)
	}
	text = text[:i] + pf + text[i:] + "\nidentity:\n"
	for n, k := range []string{"serial_number", "ct_primary", "ct_secondary", "vt_primary", "vt_secondary", "wiring_mode"} {
		addr := 3090 + n
		text += fmt.Sprintf("  - {key: %s, label: %s, addr: %d, type: uint16}\n", k, k, addr)
		b.sim.SetRaw(10, uint16(addr), 100)
	}
	tpl := filepath.Join(b.dir, "full.yaml")
	require.NoError(t, os.WriteFile(tpl, []byte(text), 0o600))
	host, port, _ := strings.Cut(b.sim.Addr(), ":")
	run := func(extra ...string) (int, string, string) {
		return b.run(append([]string{"commission", "-type", "modbus_tcp", "-host", host, "-port", port,
			"-unit", "10", "-template-file", tpl}, extra...)...)
	}
	inputs := []string{"-nominal-voltage", "230", "-nominal-voltage-ll", "400", "-feeder", "importing",
		"-samples", "2", "-interval", "300ms"}
	// A pass needs a counter that moves between two readings.
	stop, done := make(chan struct{}), make(chan struct{})
	defer func() { close(stop); <-done }()
	go func() {
		defer close(done)
		for n := int64(1000); ; n++ {
			b.sim.SetInt64(10, 3204, n)
			select {
			case <-stop:
				return
			case <-time.After(50 * time.Millisecond):
			}
		}
	}()

	code, out, errs := run(inputs...)
	assert.Equal(t, 0, code, errs+out)
	assert.Contains(t, out, "Result: PASS")
	assert.NotContains(t, out, "register numbers not configured")

	code, out, _ = run()
	assert.Equal(t, 3, code, out)
	assert.Contains(t, out, "Result: INCOMPLETE")

	b.sim.SetFloat32(10, 3110, 60)
	code, out, _ = run(inputs...)
	assert.Equal(t, 1, code, out)
	assert.Contains(t, out, "Result: FAIL")

	code, _, _ = run("-no-such-flag")
	assert.Equal(t, 2, code)
}

// -force never replaces the site config in use (or the template given by flag),
// whatever the spelling of the name.
func TestOutputMayNotBeTheSiteConfig(t *testing.T) {
	b := newBench(t)
	before, err := os.ReadFile(b.cfg)
	require.NoError(t, err)
	spellings := []string{b.cfg, filepath.Join(b.dir, ".", "site.yaml")}
	if runtime.GOOS == "windows" {
		spellings = append(spellings, filepath.Join(b.dir, "SITE.YAML"))
	}
	link := filepath.Join(b.dir, "other-name.yaml")
	require.NoError(t, os.Link(b.cfg, link))
	spellings = append(spellings, link)
	for _, out := range spellings {
		for _, args := range [][]string{
			{"commission", "-out", out}, {"commission", "-json", out}, {"commission", "-csv", out},
			{"dump", "-start", "3000", "-count", "2", "-csv", out},
		} {
			args = append(args, "-config", b.cfg, "-device", "mtr-tcp", "-force")
			code, _, errs := b.run(args...)
			assert.Equal(t, 2, code, args)
			assert.Contains(t, errs, "site config or template in use", args)
			got, err := os.ReadFile(b.cfg)
			require.NoError(t, err)
			require.Equal(t, string(before), string(got), args)
		}
	}
	assert.Empty(t, b.sim.Requests(), "refused before the meter is read")

	src, err := os.ReadFile(filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	require.NoError(t, err)
	tpl := filepath.Join(b.dir, "tpl.yaml")
	require.NoError(t, os.WriteFile(tpl, src, 0o600))
	host, port, _ := strings.Cut(b.sim.Addr(), ":")
	code, _, errs := b.run("commission", "-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10",
		"-template-file", tpl, "-out", tpl, "-force")
	assert.Equal(t, 2, code, errs)
	got, err := os.ReadFile(tpl)
	require.NoError(t, err)
	assert.Equal(t, string(src), string(got))
}

// The renderer takes at most 200 characters of sign-off text, so the collector
// refuses a longer one before it reads the meter.
func TestSignoffTextLimit(t *testing.T) {
	b := newBench(t)
	long := strings.Repeat("a", 201)
	// 101 characters that the renderer counts as 202.
	wide := strings.Repeat("\U0001F600", 101)
	for _, c := range [][]string{
		{"-engineer", long, "-engineer-role", "r"}, {"-engineer", "n", "-engineer-role", long},
		{"-client-rep", long, "-client-rep-role", "r"}, {"-client-rep", "n", "-client-rep-role", wide},
	} {
		code, _, errs := b.run(append([]string{"commission", "-config", b.cfg, "-device", "mtr-tcp"}, c...)...)
		assert.Equal(t, 2, code, c[0])
		assert.Contains(t, errs, "longer than 200 characters", c[0])
	}
	assert.Empty(t, b.sim.Requests())
	ok := strings.Repeat("a", 200)
	code, out, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-engineer", ok, "-engineer-role", ok)
	assert.Equal(t, 3, code, errs+out)
}

// Answer 9: a template that cannot be loaded is a usage error; a meter that
// does not answer is a FAIL.
func TestBadTemplateIsAUsageErrorAndASilentMeterIsAFail(t *testing.T) {
	b := newBench(t)
	bad := filepath.Join(b.dir, "bad.yaml")
	require.NoError(t, os.WriteFile(bad, []byte("template: [\n"), 0o600))
	code, _, errs := b.run("commission", "-type", "modbus_tcp", "-host", "127.0.0.1", "-port", "502", "-unit", "1", "-template-file", bad)
	assert.Equal(t, 2, code, errs)
	code, _, errs = b.run("commission", "-type", "nope", "-unit", "1", "-template-file",
		filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	assert.Equal(t, 2, code, errs)
	b.sim.RejectRange(10, 3060, 3061)
	code, _, _ = b.run("commission", "-config", b.cfg, "-device", "mtr-tcp")
	assert.Equal(t, 1, code)
}

// --help says what the exit codes are.
func TestHelpExitCodes(t *testing.T) {
	_, out, _ := newBench(t).run("commission", "--help")
	assert.Contains(t, out, "2 the check\nwas not completed")
	assert.Contains(t, out, "report could not be saved")
	assert.Contains(t, out, "1 FAIL (a meter read failed or the result is fail)")
}

// The client's PDF and Excel files are made only from the JSON, so what a PM5500
// run writes there (and in the Markdown) is checked field by field.
func TestPM5500RunWritesTheReportFields(t *testing.T) {
	b := newBench(t)
	md, js := filepath.Join(b.dir, "r.md"), filepath.Join(b.dir, "r.json")
	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", md, "-json", js,
		"-engineer", "E", "-engineer-role", "Site engineer", "-client-rep", "C", "-client-rep-role", "Plant manager")
	require.Equal(t, 3, code, errs)

	text, err := os.ReadFile(md)
	require.NoError(t, err)
	assert.Contains(t, string(text), "| Current THD | optional |")
	assert.Contains(t, string(text), "| Frequency | required |")

	raw, err := os.ReadFile(js)
	require.NoError(t, err)
	var doc struct {
		Missing []string `json:"missingRegisters"`
		Signoff struct {
			EngineerRole  string `json:"engineerRole"`
			ClientRepRole string `json:"clientRepRole"`
		} `json:"signoff"`
		Checks []struct {
			Name     string `json:"name"`
			Optional bool   `json:"optional"`
		} `json:"checks"`
	}
	require.NoError(t, json.Unmarshal(raw, &doc))
	optional := map[string]bool{}
	for _, c := range doc.Checks {
		optional[c.Name] = c.Optional
	}
	require.Contains(t, optional, "Current THD")
	require.Contains(t, optional, "Frequency")
	assert.True(t, optional["Current THD"])
	assert.False(t, optional["Frequency"])
	assert.Equal(t, []string{"serial number", "CT ratio", "VT/PT ratio", "wiring mode", "per-phase power factor"}, doc.Missing)
	assert.Equal(t, "Site engineer", doc.Signoff.EngineerRole)
	assert.Equal(t, "Plant manager", doc.Signoff.ClientRepRole)
}

// hookWriter runs a function at the first write, then fails if asked to.
type hookWriter struct {
	hook func()
	err  error
}

func (w *hookWriter) Write(p []byte) (int, error) {
	if w.hook != nil {
		w.hook()
		w.hook = nil
	}
	return len(p), w.err
}

// Answer 53: a report that cannot be saved after a good read means the check was
// not completed (2), not that the meter failed (1).
func TestUnsavedReportIsNotCompleted(t *testing.T) {
	b := newBench(t)
	var errb bytes.Buffer
	code := run([]string{"commission", "-config", b.cfg, "-device", "mtr-tcp"}, &hookWriter{err: fmt.Errorf("pipe closed")}, &errb)
	assert.Equal(t, 2, code, "printing the report failed")
	assert.Contains(t, errb.String(), "the check was not completed")

	// The folder of a later output disappears after the meter was read.
	for _, args := range [][]string{
		{"commission", "-out", filepath.Join(b.dir, "a.md"), "-json"},
		{"commission", "-out", filepath.Join(b.dir, "b.md"), "-csv"},
		{"dump", "-start", "3000", "-count", "2", "-json"},
		{"dump", "-start", "3000", "-count", "2", "-csv"},
	} {
		gone := filepath.Join(b.dir, "gone")
		require.NoError(t, os.MkdirAll(gone, 0o700))
		args = append(args, filepath.Join(gone, "x.out"), "-config", b.cfg, "-device", "mtr-tcp")
		errb.Reset()
		code = run(args, &hookWriter{hook: func() { require.NoError(t, os.RemoveAll(gone)) }}, &errb)
		assert.Equal(t, 2, code, args)
		assert.Contains(t, errb.String(), "the check was not completed", args)
	}

	// The Markdown file itself.
	r, err := driver.New(driver.Options{Type: config.TypeModbusTCP, Host: "127.0.0.1", Port: simPort(t, b), Timeout: time.Second})
	require.NoError(t, err)
	defer func() { _ = r.Close() }()
	tpl, err := config.LoadTemplate(filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	require.NoError(t, err)
	errb.Reset()
	code = runCommission(context.Background(), &commission.Requester{Reader: r, Unit: 10}, target{tpl: tpl},
		probeFlags{samples: 1, out: filepath.Join(b.dir, "no-such-dir", "r.md")}, io.Discard, &errb)
	assert.Equal(t, 2, code)
	assert.Contains(t, errb.String(), "the check was not completed")
}

func simPort(t *testing.T, b *bench) int {
	t.Helper()
	_, p, err := net.SplitHostPort(b.sim.Addr())
	require.NoError(t, err)
	n, err := strconv.Atoi(p)
	require.NoError(t, err)
	return n
}

// Answer 56: a report with no sign-off names is made, to be signed by hand.
func TestReportWithoutSignoffNamesIsAllowed(t *testing.T) {
	code, out, errs := newBenchRun(t, "commission")
	assert.Equal(t, 3, code, errs)
	assert.Contains(t, out, "| Engineer |  |  |  |")
}

func newBenchRun(t *testing.T, cmd string) (int, string, string) {
	t.Helper()
	b := newBench(t)
	return b.run(cmd, "-config", b.cfg, "-device", "mtr-tcp")
}

// The serial number the client gets comes from the collector's JSON: it must be
// the digits of the meter's label, also from 1,000,000 up.
func TestLargeSerialNumberIsWrittenInFull(t *testing.T) {
	b := newBench(t)
	src, err := os.ReadFile(filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	require.NoError(t, err)
	tpl := filepath.Join(b.dir, "serial.yaml")
	require.NoError(t, os.WriteFile(tpl, append(src, []byte("\nidentity:\n  - {key: serial_number, label: Serial number, addr: 3090, type: uint32}\n")...), 0o600))
	b.sim.SetRaw(10, 3090, 0x0012, 0xD687) // 1234567
	host, port, _ := strings.Cut(b.sim.Addr(), ":")
	js := filepath.Join(b.dir, "r.json")
	code, _, errs := b.run("commission", "-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10", "-template-file", tpl, "-json", js)
	require.Equal(t, 3, code, errs)
	raw, err := os.ReadFile(js)
	require.NoError(t, err)
	assert.Contains(t, string(raw), `"valueText": "1234567"`)
	assert.NotContains(t, string(raw), "1.234567e+06")
}

// -force may not replace a template the site uses, nor the site config in the
// default place when the run gives the meter by flags.
func TestOutputMayNotBeATemplateOrTheDefaultConfig(t *testing.T) {
	b := newBench(t)
	src, err := os.ReadFile(filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	require.NoError(t, err)
	dir := filepath.Join(b.dir, "templates")
	require.NoError(t, os.Mkdir(dir, 0o700))
	used := filepath.Join(dir, "schneider_pm5500.yaml")
	require.NoError(t, os.WriteFile(used, src, 0o600))
	cfg, err := os.ReadFile(b.cfg)
	require.NoError(t, err)
	abs, err := filepath.Abs(filepath.Join("..", "..", "templates"))
	require.NoError(t, err)
	changed := strings.Replace(string(cfg), fmt.Sprintf("%q", filepath.ToSlash(abs)), fmt.Sprintf("%q", filepath.ToSlash(dir)), 1)
	require.NotEqual(t, string(cfg), changed)
	require.NoError(t, os.WriteFile(b.cfg, []byte(changed), 0o600))
	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", used, "-force")
	assert.Equal(t, 2, code, errs)
	assert.Contains(t, errs, "template in use")

	def := defaultConfigPath(exeDir())
	_, err = os.Stat(def)
	require.True(t, os.IsNotExist(err), "the test binary has no config of its own")
	require.NoError(t, os.MkdirAll(filepath.Dir(def), 0o700))
	t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(def)) })
	require.NoError(t, os.WriteFile(def, cfg, 0o600))
	host, port, _ := strings.Cut(b.sim.Addr(), ":")
	code, _, errs = b.run("commission", "-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10",
		"-template-file", used, "-out", def, "-force")
	assert.Equal(t, 2, code, errs)
	// Nor when the run reads another config.
	code, _, errs = b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", def, "-force")
	assert.Equal(t, 2, code, errs)
	for path, want := range map[string][]byte{used: src, def: cfg} {
		got, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.Equal(t, string(want), string(got), path)
	}
	assert.Empty(t, b.sim.Requests())
}

// A run that stopped early says so, and why, in the JSON.
func TestStoppedEarlyIsInTheJSON(t *testing.T) {
	b := newBench(t)
	js := filepath.Join(b.dir, "r.json")
	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-unit", "99", "-json", js)
	require.Equal(t, 1, code, errs)
	raw, err := os.ReadFile(js)
	require.NoError(t, err)
	assert.Contains(t, string(raw), `"stoppedEarly": true`)
	assert.NotContains(t, string(raw), `"stopReason": ""`)
}

// The installer's layout: the program in <root>\bin, the config and the
// templates beside it. Neither may be replaced by a report.
func TestOutputMayNotBeTheInstalledFiles(t *testing.T) {
	b := newBench(t)
	root := t.TempDir()
	was := executableDir
	executableDir = func() string { return filepath.Join(root, "bin") }
	t.Cleanup(func() { executableDir = was })
	cfg, err := os.ReadFile(b.cfg)
	require.NoError(t, err)
	tpl, err := filepath.Abs(filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	require.NoError(t, err)
	installed := []string{filepath.Join(root, "config", "site.yaml"), filepath.Join(root, "templates", "other.yaml")}
	for _, p := range installed {
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o700))
		require.NoError(t, os.WriteFile(p, cfg, 0o600))
	}
	host, port, _ := strings.Cut(b.sim.Addr(), ":")
	for _, out := range append(installed, b.cfg) {
		for _, args := range [][]string{
			{"-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10", "-template-file", tpl, "-config", b.cfg},
			{"-config", b.cfg, "-device", "mtr-tcp"},
		} {
			code, _, errs := b.run(append([]string{"commission", "-out", out, "-force"}, args...)...)
			assert.Equal(t, 2, code, "%s %v: %s", out, args, errs)
			assert.Contains(t, errs, "in use")
		}
		got, err := os.ReadFile(out)
		require.NoError(t, err)
		assert.Equal(t, string(cfg), string(got), out)
	}
	assert.Empty(t, b.sim.Requests())
}

func TestReportNamesTheSiteAndHelpSaysIncomplete(t *testing.T) {
	b := newBench(t)
	md, js := filepath.Join(b.dir, "r.md"), filepath.Join(b.dir, "r.json")
	code, _, errs := b.run("commission", "-config", b.cfg, "-device", "mtr-tcp", "-out", md, "-json", js)
	require.Equal(t, 3, code, errs)
	for path, want := range map[string]string{md: "| Site | Bench |", js: `"siteName": "Bench"`} {
		raw, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.Contains(t, string(raw), want)
	}
	assert.Contains(t, commissionUsage, "3 INCOMPLETE")
}

// -force may replace nothing of an installed service: its password, its unsent
// readings and its settings are refused under any spelling of the path.
func TestOutputMayNotBeInsideTheInstall(t *testing.T) {
	b := newBench(t)
	base := t.TempDir()
	root := filepath.Join(base, "QtecEMS-install")
	was := executableDir
	t.Cleanup(func() { executableDir = was })
	files := []string{"bin/ems-cli.ps1", "config/api.env", "secrets/db-password.txt", "data/buffer.db", "logs/api.log", "data/old/buffer.db"}
	for i, f := range files {
		files[i] = filepath.Join(root, filepath.FromSlash(f))
		require.NoError(t, os.MkdirAll(filepath.Dir(files[i]), 0o700))
		require.NoError(t, os.WriteFile(files[i], []byte("keep"), 0o600))
	}
	installedCfg := filepath.Join(root, "config", "site.yaml")
	cfg, err := os.ReadFile(b.cfg)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(installedCfg, cfg, 0o600))
	tpl, err := filepath.Abs(filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	require.NoError(t, err)

	link := filepath.Join(base, "hard.md")
	require.NoError(t, os.Link(files[2], link))
	outs := append(append([]string{}, files...), link,
		filepath.Join(root, "data", "new-report.md"),
		filepath.Join(root, "logs", "sub", "new.md"),
		root+string(filepath.Separator)+"templates"+string(filepath.Separator)+".."+string(filepath.Separator)+"secrets"+string(filepath.Separator)+"db-password.txt")
	if runtime.GOOS == "windows" {
		outs = append(outs, strings.ToUpper(files[3]))
		for name, target := range map[string]string{"j-data": filepath.Join(root, "data"), "j-sub": filepath.Join(root, "data", "old"), "j-root": root} {
			j := filepath.Join(base, name)
			out, err := exec.Command("cmd", "/c", "mklink", "/J", j, target).CombinedOutput()
			require.NoError(t, err, string(out))
			t.Cleanup(func() { _ = os.Remove(j) })
			file := "buffer.db"
			if name == "j-root" {
				file = filepath.Join("secrets", "db-password.txt")
			}
			outs = append(outs, filepath.Join(j, file))
		}
		// The short (8.3) name, when the volume makes them.
		sc := exec.Command("cmd", "/c", "for %I in (.) do @echo %~sI") // no quoting needed
		sc.Dir = root
		short, err := sc.Output()
		t.Log("short name:", strings.TrimSpace(string(short)), err)
		if s := strings.TrimSpace(string(short)); err == nil && s != "" && !strings.EqualFold(s, root) {
			outs = append(outs, filepath.Join(s, "secrets", "db-password.txt"))
		}
	}

	host, port, _ := strings.Cut(b.sim.Addr(), ":")
	direct := []string{"-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10", "-template-file", tpl}
	// The program in the install's bin (all three ways), and a program built
	// elsewhere that reads the install's config.
	for _, run := range []struct {
		exe  string
		args []string
	}{
		{filepath.Join(root, "bin"), direct},
		{filepath.Join(root, "bin"), []string{"-config", installedCfg, "-device", "mtr-tcp"}},
		{filepath.Join(root, "bin"), []string{"-config", b.cfg, "-device", "mtr-tcp"}},
		{b.dir, []string{"-config", installedCfg, "-device", "mtr-tcp"}},
	} {
		executableDir = func() string { return run.exe }
		for _, out := range outs {
			code, _, errs := b.run(append([]string{"commission", "-force", "-json", out}, run.args...)...)
			assert.Equal(t, 2, code, "%s %v: %s", out, run.args, errs)
		}
	}
	for _, f := range files {
		got, err := os.ReadFile(f)
		require.NoError(t, err)
		assert.Equal(t, "keep", string(got), f)
	}
	assert.Empty(t, b.sim.Requests())

	// A report folder beside them is allowed, and a folder without the install
	// layout (a developer's checkout) is as before.
	assert.NoError(t, checkOutsideInstall(installRoots(filepath.Join(root, "bin"), ""), filepath.Join(base, "r.md")))
	dev := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(dev, "config"), 0o700))
	require.NoError(t, os.MkdirAll(filepath.Join(dev, "data"), 0o700))
	assert.NotContains(t, installRoots(filepath.Join(dev, "bin"), filepath.Join(dev, "config", "site.yaml")), dev)
}

// The kWh counter rules on the simulator (answers 11 and 12 of 25 December): a
// standing counter under load is NOT VERIFIED, one that moves slowly is not
// flagged, also for a counter in kWh, and the report asks for Max kW.
func TestKWhCounterOnTheSimulator(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	require.NoError(t, err)
	for _, unit := range []string{"Wh", "kWh"} {
		for _, moves := range []bool{false, true} {
			b := newBench(t)
			b.sim.SetFloat32(10, 3060, 20) // two steps take 0.36 s of 1 Wh, 6 min of 1 kWh
			tpl := filepath.Join(b.dir, "counter.yaml")
			re := regexp.MustCompile(`(key: e_act_del,.*unit: )Wh`)
			require.True(t, re.Match(src))
			require.NoError(t, os.WriteFile(tpl, re.ReplaceAll(src, []byte("${1}"+unit)), 0o600))
			stop, done := make(chan struct{}), make(chan struct{})
			go func() {
				defer close(done)
				for n := int64(0); ; n++ {
					if moves {
						b.sim.SetInt64(10, 3204, 1000+n) // one step at a time
					}
					select {
					case <-stop:
						return
					case <-time.After(200 * time.Millisecond):
					}
				}
			}()
			host, port, _ := strings.Cut(b.sim.Addr(), ":")
			md := filepath.Join(b.dir, "r.md")
			code, _, errs := b.run("commission", "-type", "modbus_tcp", "-host", host, "-port", port, "-unit", "10",
				"-template-file", tpl, "-samples", "2", "-interval", "700ms", "-out", md)
			close(stop)
			<-done
			require.Equal(t, 3, code, errs) // this template is never a PASS
			raw, err := os.ReadFile(md)
			require.NoError(t, err)
			want := "| kWh and total kW values | required | both give a value; the kWh counter moves under load (2 or more readings) | NOT VERIFIED | e_act_del did not move"
			if moves {
				want = "| kWh and total kW values | required | both give a value; the kWh counter moves under load (2 or more readings) | PASS |"
			} else {
				why := "(one register step is 1 Wh); compare"
				if unit == "kWh" {
					why = "too close together to judge (two register steps of 1 kWh at 20 kW); read again after 6 min"
				}
				assert.Contains(t, string(raw), why)
			}
			assert.Contains(t, string(raw), want, "%s, moves %v", unit, moves)
			assert.Contains(t, string(raw), "Max kW set in the EMS: ____________ kW (required before signing)")
		}
	}
}
