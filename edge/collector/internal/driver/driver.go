// Package driver is the read-only Modbus transport layer of the collector.
//
// Read-only enforcement is layered: the Reader interface has no write method,
// ParseFunctionCode only yields function codes 3 and 4, a run-time guard
// rejects any other FunctionCode before network I/O, and a unit test scans
// this package's sources for Write* calls.
package driver

import (
	"context"
	"fmt"
	"time"
)

// FunctionCode is a Modbus function code. Only the two read codes below are
// exported; ParseFunctionCode is the sanctioned way to build one from config.
type FunctionCode uint8

const (
	// FCReadHoldingRegisters is Modbus function 0x03.
	FCReadHoldingRegisters FunctionCode = 3
	// FCReadInputRegisters is Modbus function 0x04.
	FCReadInputRegisters FunctionCode = 4
)

// ParseFunctionCode accepts only 3 and 4.
func ParseFunctionCode(n int) (FunctionCode, error) {
	switch n {
	case int(FCReadHoldingRegisters):
		return FCReadHoldingRegisters, nil
	case int(FCReadInputRegisters):
		return FCReadInputRegisters, nil
	}
	return 0, fmt.Errorf("driver: function code %d is not allowed (read-only: only 3 and 4)", n)
}

// Valid reports whether fc is one of the two permitted read function codes.
func (fc FunctionCode) Valid() bool {
	return fc == FCReadHoldingRegisters || fc == FCReadInputRegisters
}

// Reader reads raw 16-bit register words. Its method set is deliberately
// limited to these two methods.
//
// wireAddr is the protocol (zero-based) address, i.e. register number minus 1.
// Words are returned exactly as received (big-endian per register); no
// decoding is performed.
//
// A Reader is NOT safe for concurrent use: use one goroutine per connection
// (one worker per connection, one request in flight).
type Reader interface {
	ReadRegisters(ctx context.Context, unit uint8, fc FunctionCode, wireAddr, count uint16) ([]uint16, error)
	Close() error
}

// Options configures New.
type Options struct {
	Type    string        // "modbus_tcp", "modbus_rtu" or "modbus_rtu_over_tcp"
	Host    string        // TCP host or IP (modbus_tcp, modbus_rtu_over_tcp)
	Port    int           // TCP port (modbus_tcp, modbus_rtu_over_tcp)
	Timeout time.Duration // per-request timeout (default 2s when zero)

	// Serial settings (modbus_rtu only).
	SerialPort string // device, e.g. COM3 or /dev/ttyUSB0
	Baud       int    // 1200..115200
	DataBits   int    // 8
	Parity     string // "none", "even" or "odd"
	StopBits   int    // 1 or 2
}

// New builds a Reader for the given transport type.
func New(o Options) (Reader, error) {
	switch o.Type {
	case "modbus_tcp":
		return newTCPReader(o)
	case "modbus_rtu":
		return newRTUReader(o)
	case "modbus_rtu_over_tcp":
		return newRTUOverTCPReader(o)
	default:
		return nil, fmt.Errorf("driver: unknown transport type %q", o.Type)
	}
}
