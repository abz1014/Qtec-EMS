package commission

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
)

// fake is a driver.Reader with scripted answers.
type fake struct {
	regs   map[uint16]uint16 // by wire address
	script []error           // consumed first, one per call
	reject [][2]uint16       // wire ranges answering exception 02
	calls  []call
}

type call struct {
	fc          driver.FunctionCode
	wire, count uint16
}

func (f *fake) ReadRegisters(_ context.Context, _ uint8, fc driver.FunctionCode, wire, count uint16) ([]uint16, error) {
	f.calls = append(f.calls, call{fc, wire, count})
	if len(f.script) > 0 {
		err := f.script[0]
		f.script = f.script[1:]
		if err != nil {
			return nil, err
		}
	}
	for _, r := range f.reject {
		if wire <= r[1] && r[0] <= wire+count-1 {
			return nil, &driver.ExceptionError{Code: 0x02}
		}
	}
	out := make([]uint16, count)
	for i := range out {
		out[i] = f.regs[wire+uint16(i)]
	}
	return out, nil
}
func (f *fake) Close() error { return nil }

func f32(v float32) (uint16, uint16) {
	b := math.Float32bits(v)
	return uint16(b >> 16), uint16(b)
}

func loadTemplate(t *testing.T) *config.Template {
	t.Helper()
	tpl, err := config.LoadTemplate(filepath.Join("..", "..", "templates", "schneider_pm5500.yaml"))
	require.NoError(t, err)
	return tpl
}

func TestRequesterRetriesAndStats(t *testing.T) {
	f := &fake{script: []error{driver.ErrTimeout, nil}}
	q := &Requester{Reader: f, Unit: 1, Retries: 2}
	_, out := q.Read(context.Background(), driver.FCReadHoldingRegisters, 0, 2)
	assert.True(t, out.OK())
	assert.Equal(t, 2, out.Attempts)
	assert.Equal(t, 1, q.Stats.RetriesUsed)
	assert.Equal(t, 2, q.Stats.Attempts)
	assert.Equal(t, 1, q.Stats.RespN)

	// An exception is final: no retry, and it counts as an answer.
	f = &fake{script: []error{&driver.ExceptionError{Code: 0x0B}}}
	q = &Requester{Reader: f, Unit: 1, Retries: 3}
	_, out = q.Read(context.Background(), driver.FCReadHoldingRegisters, 0, 2)
	assert.Equal(t, ClassException, out.Class)
	assert.Equal(t, uint8(0x0B), out.Exception)
	assert.Equal(t, 1, out.Attempts)
	assert.Equal(t, "exception 0x0B (gateway target failed to respond)", out.Code())
	assert.Equal(t, 1, q.Stats.Exceptions)
	assert.Equal(t, 1, q.Stats.RespN)
}

func TestRequesterClasses(t *testing.T) {
	for err, want := range map[error]string{
		driver.ErrTimeout:        ClassTimeout,
		driver.ErrCRC:            ClassCRC,
		driver.ErrConnection:     ClassConnection,
		driver.ErrInvalidRequest: ClassInvalid,
	} {
		q := &Requester{Reader: &fake{script: []error{err, err, err}}, Retries: 2}
		_, out := q.Read(context.Background(), driver.FCReadInputRegisters, 0, 1)
		assert.Equal(t, want, out.Class, err.Error())
	}
}

func TestRequesterStopsAfterConsecutiveCommFailures(t *testing.T) {
	f := &fake{script: []error{driver.ErrTimeout, driver.ErrTimeout, driver.ErrTimeout, driver.ErrTimeout}}
	q := &Requester{Reader: f, Retries: 1, MaxCommFailures: 2}
	for i := 0; i < 4; i++ {
		q.Read(context.Background(), driver.FCReadHoldingRegisters, 0, 1)
	}
	assert.True(t, q.Tripped())
	assert.Len(t, f.calls, 4, "2 reads x 2 attempts, then no more I/O")
	assert.Equal(t, 2, q.Stats.Skipped)

	// An exception resets the run.
	f = &fake{script: []error{driver.ErrTimeout, &driver.ExceptionError{Code: 2}, driver.ErrTimeout}}
	q = &Requester{Reader: f, MaxCommFailures: 2}
	for i := 0; i < 3; i++ {
		q.Read(context.Background(), driver.FCReadHoldingRegisters, 0, 1)
	}
	assert.False(t, q.Tripped())
}

func TestRequesterRefusesWriteFunctionCode(t *testing.T) {
	// driver.FunctionCode only has the two read codes; any other value is refused by the driver guard.
	assert.False(t, driver.FunctionCode(6).Valid())
	_, err := driver.ParseFunctionCode(16)
	assert.Error(t, err)
}

func TestDecodeTag(t *testing.T) {
	tpl := loadTemplate(t)
	tag := func(k string) config.Tag {
		for _, x := range tpl.Tags {
			if x.Key == k {
				return x
			}
		}
		t.Fatalf("no tag %s", k)
		return config.Tag{}
	}
	hi, lo := f32(230.5)
	d := DecodeTag(tag("v_an"), []uint16{hi, lo}, tpl.WordOrder)
	assert.Equal(t, "good", d.Quality)
	assert.Equal(t, "230.5", d.Text)

	// Sentinel and NaN: no value.
	d = DecodeTag(tag("v_an"), []uint16{0xFFC0, 0x0000}, tpl.WordOrder)
	assert.Equal(t, "bad_value", d.Quality)
	assert.Empty(t, d.Text)
	assert.Contains(t, d.Reason, "sentinel")

	// Outside the template's own range (freq max 70): value still shown, reason names the template range.
	hi, lo = f32(120)
	d = DecodeTag(tag("freq"), []uint16{hi, lo}, tpl.WordOrder)
	assert.Equal(t, "bad_value", d.Quality)
	assert.Equal(t, "120", d.Text)
	assert.Contains(t, d.Reason, "template's own range [42 .. 70]")

	// int64 counter shown as an integer.
	d = DecodeTag(tag("e_act_del"), []uint16{0, 0, 0x12, 0xD68A}, tpl.WordOrder)
	assert.Equal(t, "1234570", d.Text)

	// Wrong word count is a config error, not a panic.
	d = DecodeTag(tag("e_act_del"), []uint16{1}, tpl.WordOrder)
	assert.Equal(t, "config_error", d.Quality)
}

func TestDumpDecodesTemplatePointsAndBisectsExceptions(t *testing.T) {
	tpl := loadTemplate(t)
	hi, lo := f32(10)
	f := &fake{
		regs:   map[uint16]uint16{2999: hi, 3000: lo}, // register 3000-3001 (i_a), wire 2999
		reject: [][2]uint16{{3003, 3004}},             // wire = registers 3004-3005 (i_c)
	}
	q := &Requester{Reader: f, Unit: 10}
	res, err := Dump(context.Background(), q, tpl, DumpRequest{FC: driver.FCReadHoldingRegisters, Start: 3000, Count: 8, Addressing: config.OneBased, MaxBlock: 125})
	require.NoError(t, err)
	require.Len(t, res.Rows, 8)
	assert.Equal(t, 3000, res.Rows[0].Reg)
	assert.Equal(t, uint16(2999), res.Rows[0].Wire)
	assert.Equal(t, "0x4120", res.Rows[0].Hex)
	assert.Equal(t, "16672", res.Rows[0].Dec)
	assert.Equal(t, "i_a (word 1/2)", res.Rows[0].Point)
	assert.Equal(t, "10", res.Rows[0].Value)
	assert.Equal(t, "A", res.Rows[0].Unit)
	// Registers 3004, 3005 are unreadable, the rest of the range still read.
	assert.Equal(t, ClassOK, res.Rows[3].Read)
	assert.Equal(t, "exception 0x02 (illegal data address)", res.Rows[4].Read)
	assert.Equal(t, "exception 0x02 (illegal data address)", res.Rows[5].Read)
	assert.Equal(t, ClassOK, res.Rows[6].Read)
	assert.Empty(t, res.Rows[4].Value)
	for _, c := range f.calls {
		assert.True(t, c.fc.Valid())
	}

	var tab bytes.Buffer
	require.NoError(t, res.WriteTable(&tab))
	assert.Contains(t, tab.String(), "REG")
	assert.Contains(t, tab.String(), "i_a (word 1/2)")
	var csvb, jsb bytes.Buffer
	require.NoError(t, res.WriteCSV(&csvb))
	assert.Equal(t, 9, strings.Count(csvb.String(), "\n"))
	require.NoError(t, res.WriteJSON(&jsb))
	assert.Contains(t, jsb.String(), `"wire_address": 2999`)
}

func TestDumpSplitsLargeRangesAndValidates(t *testing.T) {
	f := &fake{}
	q := &Requester{Reader: f}
	res, err := Dump(context.Background(), q, nil, DumpRequest{FC: driver.FCReadInputRegisters, Start: 0, Count: 300, Addressing: config.ZeroBased, MaxBlock: 100})
	require.NoError(t, err)
	assert.Len(t, res.Rows, 300)
	require.Len(t, f.calls, 3)
	assert.Equal(t, uint16(100), f.calls[0].count)
	assert.Equal(t, uint16(200), f.calls[2].wire)
	assert.Equal(t, driver.FCReadInputRegisters, f.calls[0].fc)

	_, err = Dump(context.Background(), q, nil, DumpRequest{FC: 6, Start: 0, Count: 1, Addressing: config.ZeroBased})
	assert.ErrorContains(t, err, "not allowed")
	_, err = Dump(context.Background(), q, nil, DumpRequest{FC: 3, Start: 0, Count: 1, Addressing: config.OneBased})
	assert.ErrorContains(t, err, "address space")
	_, err = Dump(context.Background(), q, nil, DumpRequest{FC: 3, Start: 65535, Count: 2, Addressing: config.ZeroBased})
	assert.ErrorContains(t, err, "past the end")
	_, err = Dump(context.Background(), q, nil, DumpRequest{FC: 3, Start: 1, Count: 0, Addressing: config.ZeroBased})
	assert.Error(t, err)
	_, err = Dump(context.Background(), q, nil, DumpRequest{FC: 3, Start: 1, Count: 1})
	assert.Error(t, err)
}

func TestCommissionReport(t *testing.T) {
	tpl := loadTemplate(t)
	hi, lo := f32(230)
	fhi, flo := f32(120) // frequency outside the template's own range
	f := &fake{
		regs: map[uint16]uint16{
			3027: hi, 3028: lo, // v_an (reg 3028)
			3109: fhi, 3110: flo, // freq (reg 3110)
		},
		reject: [][2]uint16{{3053, 3054}}, // p_a (reg 3054) rejected
	}
	q := &Requester{Reader: f, Unit: 10, Retries: 1}
	facts := Facts{DeviceID: "mtr-1", DeviceName: "Meter 1", ConnID: "c1", ConnType: "modbus_tcp", Endpoint: "127.0.0.1:502", UnitID: 10, Samples: 2, Version: "dev", Platform: "x/y"}
	rep, err := Commission(context.Background(), q, tpl, facts)
	require.NoError(t, err)
	assert.Len(t, rep.Points, len(tpl.Tags))
	assert.Len(t, rep.Blocks, len(tpl.Blocks))
	assert.False(t, rep.AllReadsOK())
	for _, p := range rep.Points {
		assert.Len(t, p.Samples, 2)
	}

	var md bytes.Buffer
	require.NoError(t, rep.WriteMarkdown(&md))
	s := md.String()
	assert.Contains(t, s, "# Commissioning report: mtr-1")
	assert.Contains(t, s, "Nothing was written to the meter")
	assert.Contains(t, s, "| v_an | 3028 | 4366 0000 | 17254 0 | 230 | V |  | FAIL: 200.00% from the phase average | each phase within 2% of the phase average | 1 | ok | good | 2/2 | 0 | 1 | ")
	assert.Contains(t, s, "| p_a | 3054 | - | - | - | kW |  | NOT CHECKED: feeder direction not given (-feeder importing) | per-phase kW not negative on an importing feeder | 1 | exception 0x02 (illegal data address) | - | 0/2 | 0 | 1 | ")
	assert.Contains(t, s, "| freq | 3110 | 42F0 0000 | 17136 0 | 120 | Hz |  | FAIL: 120 Hz is outside the limit | 49.5..50.5 Hz | 1 | ok | bad_value | 2/2 | 0 | 1 | ")
	assert.Contains(t, s, "| Voltage L-L against nominal | required | within +/-10% of nominal | NOT CHECKED | nominal line-to-line voltage not given (-nominal-voltage...) |")
	assert.Contains(t, s, "exception 0x02 (illegal data address)")
	assert.Contains(t, s, "outside the template's own range [42 .. 70]")
	assert.Contains(t, s, "Not decided by this report")
	for _, banned := range []string{"should be", "plausible range", "normal range"} {
		assert.NotContains(t, s, banned)
	}

	var cb bytes.Buffer
	require.NoError(t, rep.WriteCSV(&cb))
	lines := strings.Split(strings.TrimSpace(cb.String()), "\n")
	assert.Len(t, lines, 1+2*len(tpl.Tags))
	assert.Contains(t, cb.String(), "0x02")
}

func TestCommissionStopsEarlyOnSilentMeter(t *testing.T) {
	tpl := loadTemplate(t)
	script := make([]error, 100)
	for i := range script {
		script[i] = driver.ErrTimeout
	}
	f := &fake{script: script}
	q := &Requester{Reader: f, Retries: 1, MaxCommFailures: 2}
	rep, err := Commission(context.Background(), q, tpl, Facts{DeviceID: "d", MaxCommFailures: 2})
	require.NoError(t, err)
	assert.True(t, rep.StoppedEarly)
	assert.Len(t, f.calls, 4)
	var md bytes.Buffer
	require.NoError(t, rep.WriteMarkdown(&md))
	assert.Contains(t, md.String(), "Stopped early after 2 communication failures")
	assert.Contains(t, md.String(), "| skipped |")
}

func TestCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	q := &Requester{Reader: &fake{}}
	_, out := q.Read(ctx, driver.FCReadHoldingRegisters, 0, 1)
	assert.Equal(t, ClassCancelled, out.Class)
}

// The package must reach the meter only through driver.Reader (read function
// codes only): it may not import the Modbus library or call anything write-like.
func TestPackageIsReadOnly(t *testing.T) {
	files, err := filepath.Glob("*.go")
	require.NoError(t, err)
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		require.NoError(t, err)
		src := string(b)
		assert.NotContains(t, src, "simonvetter/modbus", f)
		for _, w := range []string{"WriteRegister", "WriteCoil", "WriteRegisters", "WriteCoils", "WriteBytes", "WriteMultiple"} {
			assert.NotContains(t, src, w, f)
		}
	}
}

type failWriter struct{}

func (failWriter) Write([]byte) (int, error) { return 0, errors.New("disk full") }

func TestOutputErrorsAreReturned(t *testing.T) {
	tpl := loadTemplate(t)
	rep, err := Commission(context.Background(), &Requester{Reader: &fake{}}, tpl, Facts{DeviceID: "d"})
	require.NoError(t, err)
	assert.Error(t, rep.WriteMarkdown(failWriter{}))
	assert.Error(t, rep.WriteCSV(failWriter{}))
	res, err := Dump(context.Background(), &Requester{Reader: &fake{}}, nil, DumpRequest{FC: 3, Start: 0, Count: 2, Addressing: config.ZeroBased})
	require.NoError(t, err)
	assert.Error(t, res.WriteTable(failWriter{}))
	assert.Error(t, res.WriteCSV(failWriter{}))
	assert.Error(t, res.WriteJSON(failWriter{}))
}

func TestGatewayExceptionsCountAsCommFailures(t *testing.T) {
	script := make([]error, 500)
	for i := range script {
		script[i] = &driver.ExceptionError{Code: 0x0B}
	}
	f := &fake{script: script}
	q := &Requester{Reader: f, Retries: 2, MaxCommFailures: 3}
	rep, err := Commission(context.Background(), q, loadTemplate(t), Facts{DeviceID: "d", MaxCommFailures: 3})
	require.NoError(t, err)
	assert.True(t, rep.StoppedEarly)
	assert.Len(t, f.calls, 3, "an exception is not retried; the run stops after 3 in a row")
	assert.Contains(t, rep.StopReason, "exception 0x0B")

	// Other exceptions (illegal address) do not count.
	f = &fake{script: []error{&driver.ExceptionError{Code: 2}, &driver.ExceptionError{Code: 2}, &driver.ExceptionError{Code: 2}, &driver.ExceptionError{Code: 2}}}
	q = &Requester{Reader: f, MaxCommFailures: 2}
	for i := 0; i < 4; i++ {
		q.Read(context.Background(), driver.FCReadHoldingRegisters, 0, 1)
	}
	assert.False(t, q.Tripped())
}

func TestStopRuleEndsSampleLoop(t *testing.T) {
	script := make([]error, 100)
	for i := range script {
		script[i] = driver.ErrTimeout
	}
	q := &Requester{Reader: &fake{script: script}, MaxCommFailures: 2}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	began := time.Now()
	rep, err := Commission(ctx, q, loadTemplate(t), Facts{DeviceID: "d", Samples: 5, Interval: time.Hour, MaxCommFailures: 2})
	require.NoError(t, err)
	assert.Less(t, time.Since(began), 2*time.Second, "must not wait the interval after the stop rule tripped")
	assert.True(t, rep.StoppedEarly)
	assert.Len(t, rep.Points[0].Samples, 1)
}

// The PM5500 gap at registers 21336-21337 is not a failure: the template has
// two THD blocks that skip it (owner answer 130).
func TestThdGapIsNotAFailure(t *testing.T) {
	tpl := loadTemplate(t)
	f := &fake{reject: [][2]uint16{{21335, 21336}}} // wire addresses of registers 21336-21337
	rep, err := Commission(context.Background(), &Requester{Reader: f}, tpl, Facts{DeviceID: "d"})
	require.NoError(t, err)
	assert.True(t, rep.AllReadsOK())
	var md bytes.Buffer
	require.NoError(t, rep.WriteMarkdown(&md))
	assert.Contains(t, md.String(), "Block reads failed: 0 of 5")
	assert.Contains(t, md.String(), "Read OK in every sample: 43")
	assert.NotContains(t, md.String(), "Exit code of this command is 1")
}

func TestSummaryListsFailedBlocks(t *testing.T) {
	tpl := loadTemplate(t)
	f := &fake{reject: [][2]uint16{{3299, 3300}}} // inside no block: nothing fails
	rep, err := Commission(context.Background(), &Requester{Reader: f}, tpl, Facts{DeviceID: "d"})
	require.NoError(t, err)
	assert.True(t, rep.AllReadsOK())

	f = &fake{reject: [][2]uint16{{3763, 3764}}} // the demand block
	rep, err = Commission(context.Background(), &Requester{Reader: f}, tpl, Facts{DeviceID: "d"})
	require.NoError(t, err)
	var md bytes.Buffer
	require.NoError(t, rep.WriteMarkdown(&md))
	s := md.String()
	assert.Contains(t, s, "Block reads failed: 1 of 5 (demand: exception 0x02 (illegal data address))")
	assert.Contains(t, s, "Exit code of this command is 1")
	assert.Contains(t, s, "**FAIL**")
	assert.False(t, rep.AllReadsOK())
}

func TestDumpStopReasonAndSkippedMessage(t *testing.T) {
	script := []error{fmt.Errorf("%w: connection refused", driver.ErrConnection), fmt.Errorf("%w: connection refused", driver.ErrConnection)}
	q := &Requester{Reader: &fake{script: script}, MaxCommFailures: 1}
	res, err := Dump(context.Background(), q, nil, DumpRequest{FC: 3, Start: 0, Count: 300, Addressing: config.ZeroBased, MaxBlock: 100})
	require.NoError(t, err)
	var tab bytes.Buffer
	require.NoError(t, res.WriteTable(&tab))
	assert.Contains(t, tab.String(), "200 row(s) marked skipped")
	assert.Contains(t, tab.String(), "Last failure: connection_error: modbus: connection error: connection refused")
	assert.Contains(t, tab.String(), "connection refused", "reason also in the NOTE column")

	// Tripping on the very last request leaves nothing skipped: no message.
	q = &Requester{Reader: &fake{script: []error{driver.ErrTimeout}}, MaxCommFailures: 1}
	res, err = Dump(context.Background(), q, nil, DumpRequest{FC: 3, Start: 0, Count: 5, Addressing: config.ZeroBased})
	require.NoError(t, err)
	tab.Reset()
	require.NoError(t, res.WriteTable(&tab))
	assert.NotContains(t, tab.String(), "marked skipped")
}
