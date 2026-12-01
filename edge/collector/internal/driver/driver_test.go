package driver

import (
	"context"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/simonvetter/modbus"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

func newReader(t *testing.T, addr string, timeout time.Duration) Reader {
	t.Helper()
	host, port, err := splitAddr(addr)
	require.NoError(t, err)
	r, err := New(Options{Type: "modbus_tcp", Host: host, Port: port, Timeout: timeout})
	require.NoError(t, err)
	t.Cleanup(func() { _ = r.Close() })
	return r
}

func splitAddr(addr string) (string, int, error) {
	i := strings.LastIndex(addr, ":")
	p, err := strconv.Atoi(addr[i+1:])
	return addr[:i], p, err
}

func startSim(t *testing.T) *simserver.Server {
	t.Helper()
	s, err := simserver.Start("127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(s.Stop)
	return s
}

func TestReadFC3AndFC4(t *testing.T) {
	s := startSim(t)
	simserver.LoadPM5500Defaults(s, 10)
	s.SetRaw(10, 3110, 0x4248, 0x0000)
	r := newReader(t, s.Addr(), time.Second)

	// register 3110 -> wire 3109
	for _, fc := range []FunctionCode{FCReadHoldingRegisters, FCReadInputRegisters} {
		w, err := r.ReadRegisters(context.Background(), 10, fc, 3109, 2)
		require.NoError(t, err)
		assert.Equal(t, []uint16{0x4248, 0x0000}, w)
	}
	w, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 3203, 4)
	require.NoError(t, err)
	assert.Equal(t, []uint16{0, 0, 0x0012, 0xD687}, w)

	reqs := s.Requests()
	require.Len(t, reqs, 3)
	assert.Equal(t, uint8(3), reqs[0].FC)
	assert.Equal(t, uint8(4), reqs[1].FC)
	assert.Equal(t, uint16(3110), reqs[0].Addr)
	assert.Equal(t, uint8(10), reqs[0].Unit)
	assert.Zero(t, s.WriteAttempts())
}

func TestSilentUnitTimesOut(t *testing.T) {
	s := startSim(t)
	s.SetUnitMode(11, simserver.Silent)
	s.SetUnitMode(10, simserver.Normal)
	const timeout = 300 * time.Millisecond
	r := newReader(t, s.Addr(), timeout)

	start := time.Now()
	_, err := r.ReadRegisters(context.Background(), 11, FCReadHoldingRegisters, 0, 2)
	el := time.Since(start)
	require.ErrorIs(t, err, ErrTimeout)
	assert.Less(t, el, timeout+100*time.Millisecond)
	assert.GreaterOrEqual(t, el, timeout-50*time.Millisecond)

	// reconnects and works for another unit on the same server
	_, err = r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 2)
	require.NoError(t, err)
}

func TestContextDeadline(t *testing.T) {
	s := startSim(t)
	s.SetUnitMode(11, simserver.Silent)
	r := newReader(t, s.Addr(), 5*time.Second)
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := r.ReadRegisters(ctx, 11, FCReadHoldingRegisters, 0, 1)
	require.ErrorIs(t, err, ErrTimeout)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	assert.Less(t, time.Since(start), 400*time.Millisecond)

	// cancelled before the call: no I/O
	cctx, ccancel := context.WithCancel(context.Background())
	ccancel()
	_, err = r.ReadRegisters(cctx, 11, FCReadHoldingRegisters, 0, 1)
	require.ErrorIs(t, err, context.Canceled)
}

func TestServerStoppedThenRecovers(t *testing.T) {
	s := startSim(t)
	s.SetRaw(10, 1, 42)
	addr := s.Addr()
	r := newReader(t, addr, 500*time.Millisecond)

	w, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.NoError(t, err)
	assert.Equal(t, []uint16{42}, w)

	s.Stop()
	_, err = r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.ErrorIs(t, err, ErrConnection)
	_, err = r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.ErrorIs(t, err, ErrConnection)

	s2, err := simserver.Start(addr)
	require.NoError(t, err)
	t.Cleanup(s2.Stop)
	s2.SetRaw(10, 1, 43)
	w, err = r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.NoError(t, err)
	assert.Equal(t, []uint16{43}, w)
}

func TestExceptions(t *testing.T) {
	s := startSim(t)
	s.SetRaw(10, 1, 1)
	s.RejectRange(10, 3034, 3035)
	s.SetUnitMode(12, simserver.GatewayFail)
	r := newReader(t, s.Addr(), time.Second)

	// overlap only at the edge
	_, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 3030, 5) // regs 3031..3035
	var ee *ExceptionError
	require.ErrorAs(t, err, &ee)
	assert.True(t, ee.IsIllegalAddress())
	assert.False(t, ee.IsGatewayFailure())
	assert.NotErrorIs(t, err, ErrConnection)

	// no overlap
	_, err = r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 3030, 3) // 3031..3033
	require.NoError(t, err)

	_, err = r.ReadRegisters(context.Background(), 12, FCReadHoldingRegisters, 0, 1)
	require.ErrorAs(t, err, &ee)
	assert.True(t, ee.IsGatewayFailure())
	assert.Equal(t, uint8(0x0B), ee.Code)

	// unknown unit -> gateway failure too
	_, err = r.ReadRegisters(context.Background(), 99, FCReadHoldingRegisters, 0, 1)
	require.ErrorAs(t, err, &ee)
	assert.True(t, ee.IsGatewayFailure())

	// the connection survived all exceptions: still the only client session
	_, err = r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.NoError(t, err)
}

func TestRequestValidation(t *testing.T) {
	r, err := New(Options{Type: "modbus_tcp", Host: "127.0.0.1", Port: 1})
	require.NoError(t, err)
	for _, c := range []struct {
		name  string
		addr  uint16
		count uint16
	}{{"zero", 0, 0}, {"126", 0, 126}, {"overflow", 0xFFFF, 2}} {
		_, err := r.ReadRegisters(context.Background(), 1, FCReadHoldingRegisters, c.addr, c.count)
		assert.ErrorIs(t, err, ErrInvalidRequest, c.name)
	}
	require.NoError(t, r.Close())
	_, err = r.ReadRegisters(context.Background(), 1, FCReadHoldingRegisters, 0, 1)
	assert.ErrorIs(t, err, ErrClosed)
}

func TestNew(t *testing.T) {
	_, err := New(Options{Type: "modbus_rtu"})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "2b")
	_, err = New(Options{Type: "modbus_rtu_over_tcp"})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "2b")
	_, err = New(Options{Type: "bogus"})
	require.Error(t, err)
	_, err = New(Options{Type: "modbus_tcp", Host: "", Port: 502})
	require.Error(t, err)
	_, err = New(Options{Type: "modbus_tcp", Host: "h", Port: 0})
	require.Error(t, err)
}

func TestClassifyTable(t *testing.T) {
	type want struct {
		sentinel error
		code     uint8 // exception code when sentinel == nil
		drop     bool
	}
	cases := []struct {
		name string
		in   error
		want want
	}{
		{"timeout", modbus.ErrRequestTimedOut, want{sentinel: ErrTimeout, drop: true}},
		{"illegal fn", modbus.ErrIllegalFunction, want{code: 1}},
		{"illegal addr", modbus.ErrIllegalDataAddress, want{code: 2}},
		{"illegal value", modbus.ErrIllegalDataValue, want{code: 3}},
		{"device failure", modbus.ErrServerDeviceFailure, want{code: 4}},
		{"ack", modbus.ErrAcknowledge, want{code: 5}},
		{"busy", modbus.ErrServerDeviceBusy, want{code: 6}},
		{"parity", modbus.ErrMemoryParityError, want{code: 8}},
		{"gw path", modbus.ErrGWPathUnavailable, want{code: 0x0A}},
		{"gw target", modbus.ErrGWTargetFailedToRespond, want{code: 0x0B}},
		{"eof", errors.New("EOF"), want{sentinel: ErrConnection, drop: true}},
		{"bad unit", modbus.ErrBadUnitId, want{sentinel: ErrConnection, drop: true}},
		{"protocol", modbus.ErrProtocolError, want{sentinel: ErrConnection, drop: true}},
		{"short frame", modbus.ErrShortFrame, want{sentinel: ErrConnection, drop: true}},
		{"bad params", modbus.ErrUnexpectedParameters, want{sentinel: ErrInvalidRequest}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			out, drop := classify(c.in)
			assert.Equal(t, c.want.drop, drop)
			if c.want.sentinel != nil {
				assert.ErrorIs(t, out, c.want.sentinel)
				return
			}
			var ee *ExceptionError
			require.ErrorAs(t, out, &ee)
			assert.Equal(t, c.want.code, ee.Code)
			assert.Equal(t, c.want.code == 2, ee.IsIllegalAddress())
			assert.Equal(t, c.want.code == 0x0A || c.want.code == 0x0B, ee.IsGatewayFailure())
		})
	}
	out, drop := classify(nil)
	assert.NoError(t, out)
	assert.False(t, drop)
}

// ---- read-only enforcement ----

func TestReaderMethodSet(t *testing.T) {
	typ := reflect.TypeOf((*Reader)(nil)).Elem()
	var names []string
	for i := 0; i < typ.NumMethod(); i++ {
		names = append(names, typ.Method(i).Name)
	}
	sort.Strings(names)
	assert.Equal(t, []string{"Close", "ReadRegisters"}, names)
}

func TestParseFunctionCode(t *testing.T) {
	for _, n := range []int{1, 2, 5, 6, 15, 16, 23, 0, -1, 259} {
		_, err := ParseFunctionCode(n)
		assert.Error(t, err, n)
	}
	fc, err := ParseFunctionCode(3)
	require.NoError(t, err)
	assert.Equal(t, FCReadHoldingRegisters, fc)
	fc, err = ParseFunctionCode(4)
	require.NoError(t, err)
	assert.Equal(t, FCReadInputRegisters, fc)
}

func TestForgedFunctionCodeNoIO(t *testing.T) {
	s := startSim(t)
	s.SetRaw(10, 1, 1)
	r := newReader(t, s.Addr(), time.Second)
	for _, fc := range []FunctionCode{6, 16, 1, 0, 23} {
		_, err := r.ReadRegisters(context.Background(), 10, fc, 0, 1)
		require.ErrorIs(t, err, ErrInvalidRequest)
	}
	assert.Empty(t, s.Requests())
	assert.Zero(t, s.WriteAttempts())
}

func TestNoWriteCallsInSource(t *testing.T) {
	files, err := filepath.Glob("*.go")
	require.NoError(t, err)
	fset := token.NewFileSet()
	scanned := 0
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		require.NoError(t, err)
		file, err := parser.ParseFile(fset, f, src, 0)
		require.NoError(t, err)
		scanned++
		ast.Inspect(file, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.SelectorExpr:
				assert.False(t, strings.HasPrefix(x.Sel.Name, "Write"), "%s: selector %s", fset.Position(x.Pos()), x.Sel.Name)
			case *ast.CallExpr:
				if id, ok := x.Fun.(*ast.Ident); ok {
					assert.False(t, strings.HasPrefix(id.Name, "Write"), "%s: call %s", fset.Position(x.Pos()), id.Name)
				}
			}
			return true
		})
	}
	assert.GreaterOrEqual(t, scanned, 3)
}
