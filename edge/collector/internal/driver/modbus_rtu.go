package driver

import (
	"errors"
	"fmt"
	"net"
	"strconv"

	"github.com/simonvetter/modbus"
)

// rtuOverTCPSpeed is the nominal line speed handed to the library for RTU
// framing over TCP; it only influences inter-frame timing.
const rtuOverTCPSpeed = 19200

// newRTUOverTCPReader builds a Reader that speaks RTU framing (unit, PDU,
// CRC16) over a TCP stream, e.g. through a serial-to-Ethernet gateway in
// transparent mode.
func newRTUOverTCPReader(o Options) (*reader, error) {
	if o.Host == "" {
		return nil, errors.New("driver: host is required")
	}
	if o.Port < 1 || o.Port > 65535 {
		return nil, fmt.Errorf("driver: invalid port %d", o.Port)
	}
	t, err := resolveTimeout(o.Timeout)
	if err != nil {
		return nil, err
	}
	return &reader{
		conf: modbus.ClientConfiguration{
			URL:   "rtuovertcp://" + net.JoinHostPort(o.Host, strconv.Itoa(o.Port)),
			Speed: rtuOverTCPSpeed,
		},
		timeout: t,
	}, nil
}

// newRTUReader builds a Reader for a local serial port.
func newRTUReader(o Options) (*reader, error) {
	if o.SerialPort == "" {
		return nil, errors.New("driver: serial_port is required")
	}
	if o.Baud < 1200 || o.Baud > 115200 {
		return nil, fmt.Errorf("driver: baud %d out of range 1200..115200", o.Baud)
	}
	if o.DataBits != 8 {
		return nil, fmt.Errorf("driver: data_bits must be 8 (got %d)", o.DataBits)
	}
	var parity uint
	switch o.Parity {
	case "none":
		parity = modbus.PARITY_NONE
	case "even":
		parity = modbus.PARITY_EVEN
	case "odd":
		parity = modbus.PARITY_ODD
	default:
		return nil, fmt.Errorf("driver: parity must be none, even or odd (got %q)", o.Parity)
	}
	if o.StopBits != 1 && o.StopBits != 2 {
		return nil, fmt.Errorf("driver: stop_bits must be 1 or 2 (got %d)", o.StopBits)
	}
	t, err := resolveTimeout(o.Timeout)
	if err != nil {
		return nil, err
	}
	return &reader{
		conf: modbus.ClientConfiguration{
			URL:      "rtu://" + o.SerialPort,
			Speed:    uint(o.Baud),
			DataBits: uint(o.DataBits),
			Parity:   parity,
			StopBits: uint(o.StopBits),
		},
		timeout: t,
	}, nil
}
