package driver

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/test/rtubridge"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

func startBridge(t *testing.T, s *simserver.Server) *rtubridge.Bridge {
	t.Helper()
	b, err := rtubridge.Start("127.0.0.1:0", s.Addr())
	require.NoError(t, err)
	t.Cleanup(b.Close)
	return b
}

func newRTUOverTCP(t *testing.T, addr string, timeout time.Duration) Reader {
	t.Helper()
	host, port, err := splitAddr(addr)
	require.NoError(t, err)
	r, err := New(Options{Type: "modbus_rtu_over_tcp", Host: host, Port: port, Timeout: timeout})
	require.NoError(t, err)
	t.Cleanup(func() { _ = r.Close() })
	return r
}

func TestRTUOverTCPReadFC3AndFC4(t *testing.T) {
	s := startSim(t)
	simserver.LoadPM5500Defaults(s, 10)
	s.SetRaw(10, 3110, 0x4248, 0x0000)
	b := startBridge(t, s)
	r := newRTUOverTCP(t, b.Addr(), time.Second)

	for _, fc := range []FunctionCode{FCReadHoldingRegisters, FCReadInputRegisters} {
		w, err := r.ReadRegisters(context.Background(), 10, fc, 3109, 2)
		require.NoError(t, err)
		assert.Equal(t, []uint16{0x4248, 0x0000}, w)
	}
	reqs := s.Requests()
	require.Len(t, reqs, 2)
	assert.Equal(t, uint8(3), reqs[0].FC)
	assert.Equal(t, uint8(4), reqs[1].FC)
	assert.Equal(t, uint8(10), reqs[0].Unit)
	assert.Zero(t, b.WriteAttempts())
	assert.Zero(t, s.WriteAttempts())
}

func TestRTUOverTCPException(t *testing.T) {
	s := startSim(t)
	s.SetRaw(10, 1, 1)
	s.RejectRange(10, 3034, 3035)
	r := newRTUOverTCP(t, startBridge(t, s).Addr(), time.Second)
	_, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 3030, 5)
	var ee *ExceptionError
	require.ErrorAs(t, err, &ee)
	assert.True(t, ee.IsIllegalAddress())
	_, err = r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.NoError(t, err)
}

func TestRTUOverTCPBadCRC(t *testing.T) {
	s := startSim(t)
	s.SetRaw(10, 1, 7)
	b := startBridge(t, s)
	r := newRTUOverTCP(t, b.Addr(), time.Second)

	b.CorruptNext(1)
	_, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.ErrorIs(t, err, ErrCRC)
	assert.NotErrorIs(t, err, ErrTimeout)

	// the connection was dropped and re-established; next read is fine
	w, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.NoError(t, err)
	assert.Equal(t, []uint16{7}, w)
}

func TestRTUOverTCPSilentTimesOut(t *testing.T) {
	s := startSim(t)
	b := startBridge(t, s)
	b.SetSilent(true)
	const timeout = 300 * time.Millisecond
	r := newRTUOverTCP(t, b.Addr(), timeout)
	start := time.Now()
	_, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.ErrorIs(t, err, ErrTimeout)
	assert.Less(t, time.Since(start), timeout+300*time.Millisecond)
}

func TestRTUOverTCPForgedFunctionCodeNoIO(t *testing.T) {
	s := startSim(t)
	s.SetRaw(10, 1, 1)
	b := startBridge(t, s)
	r := newRTUOverTCP(t, b.Addr(), time.Second)
	for _, fc := range []FunctionCode{6, 16, 1, 0, 23} {
		_, err := r.ReadRegisters(context.Background(), 10, fc, 0, 1)
		require.ErrorIs(t, err, ErrInvalidRequest)
	}
	assert.Zero(t, b.Requests(), "nothing reached the wire")
	assert.Zero(t, b.WriteAttempts())
	assert.Empty(t, s.Requests())
	assert.Zero(t, s.WriteAttempts())
}

func TestRTUSerialForgedFunctionCodeNoIO(t *testing.T) {
	// The serial port does not exist: rejection must happen before any open.
	r, err := New(Options{Type: "modbus_rtu", SerialPort: "/dev/does-not-exist", Baud: 9600, DataBits: 8, Parity: "none", StopBits: 1})
	require.NoError(t, err)
	t.Cleanup(func() { _ = r.Close() })
	for _, fc := range []FunctionCode{6, 16, 5, 0} {
		_, err := r.ReadRegisters(context.Background(), 10, fc, 0, 1)
		require.ErrorIs(t, err, ErrInvalidRequest)
	}
	_, err = r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.ErrorIs(t, err, ErrConnection, "missing port is a connection-class failure")
}

func TestNewRTUValidation(t *testing.T) {
	ok := Options{Type: "modbus_rtu", SerialPort: "COM3", Baud: 9600, DataBits: 8, Parity: "even", StopBits: 1}
	r, err := New(ok)
	require.NoError(t, err)
	require.NoError(t, r.Close())

	for name, mut := range map[string]func(*Options){
		"no port":     func(o *Options) { o.SerialPort = "" },
		"baud low":    func(o *Options) { o.Baud = 300 },
		"baud high":   func(o *Options) { o.Baud = 230400 },
		"data bits 7": func(o *Options) { o.DataBits = 7 },
		"parity N":    func(o *Options) { o.Parity = "N" },
		"parity mark": func(o *Options) { o.Parity = "mark" },
		"stop 0":      func(o *Options) { o.StopBits = 0 },
		"stop 3":      func(o *Options) { o.StopBits = 3 },
		"neg timeout": func(o *Options) { o.Timeout = -1 },
	} {
		o := ok
		mut(&o)
		_, err := New(o)
		assert.Error(t, err, name)
	}
	for _, o := range []Options{
		{Type: "modbus_rtu_over_tcp", Port: 502},
		{Type: "modbus_rtu_over_tcp", Host: "h"},
		{Type: "modbus_rtu_over_tcp", Host: "h", Port: 70000},
	} {
		_, err := New(o)
		assert.Error(t, err, "%+v", o)
	}
	r, err = New(Options{Type: "modbus_rtu_over_tcp", Host: "h", Port: 502})
	require.NoError(t, err)
	require.NoError(t, r.Close())
}
