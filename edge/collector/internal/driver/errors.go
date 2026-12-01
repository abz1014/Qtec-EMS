package driver

import (
	"errors"
	"fmt"

	"github.com/simonvetter/modbus"
)

// Error classes. Callers decide on classes only, never on library strings.
var (
	// ErrTimeout: the request got no response within the timeout.
	ErrTimeout = errors.New("modbus: request timed out")
	// ErrConnection: dial, I/O or framing failure. The connection was dropped
	// and will be re-opened by the next call.
	ErrConnection = errors.New("modbus: connection error")
	// ErrCRC: a response frame failed its CRC check or was short/truncated.
	// Typical of RTU line noise; the connection is dropped and the request may
	// be retried.
	ErrCRC = errors.New("modbus: bad CRC or short frame")
	// ErrInvalidRequest: the request was refused locally before any I/O
	// (forbidden function code, bad count, address overflow).
	ErrInvalidRequest = errors.New("modbus: invalid request")
	// ErrClosed: the reader was closed.
	ErrClosed = errors.New("modbus: reader closed")
)

// ExceptionError is a Modbus exception response from the device or gateway.
type ExceptionError struct{ Code uint8 }

func (e *ExceptionError) Error() string {
	return fmt.Sprintf("modbus exception 0x%02X", e.Code)
}

// IsIllegalAddress reports exception 02 (illegal data address).
func (e *ExceptionError) IsIllegalAddress() bool { return e.Code == 0x02 }

// IsGatewayFailure reports exception 0x0A (path unavailable) or 0x0B (target
// failed to respond).
func (e *ExceptionError) IsGatewayFailure() bool { return e.Code == 0x0A || e.Code == 0x0B }

// classify maps a library error to one of the driver's error classes and
// reports whether the underlying connection must be dropped. Exceptions leave
// the connection healthy; everything else (timeouts included, since a late
// reply could desynchronise the stream) drops it.
func classify(err error) (out error, dropConn bool) {
	if err == nil {
		return nil, false
	}
	var exc uint8
	switch {
	case errors.Is(err, modbus.ErrRequestTimedOut):
		return fmt.Errorf("%w: %v", ErrTimeout, err), true
	case errors.Is(err, modbus.ErrBadCRC), errors.Is(err, modbus.ErrShortFrame):
		return fmt.Errorf("%w: %v", ErrCRC, err), true
	case errors.Is(err, modbus.ErrIllegalFunction):
		exc = 0x01
	case errors.Is(err, modbus.ErrIllegalDataAddress):
		exc = 0x02
	case errors.Is(err, modbus.ErrIllegalDataValue):
		exc = 0x03
	case errors.Is(err, modbus.ErrServerDeviceFailure):
		exc = 0x04
	case errors.Is(err, modbus.ErrAcknowledge):
		exc = 0x05
	case errors.Is(err, modbus.ErrServerDeviceBusy):
		exc = 0x06
	case errors.Is(err, modbus.ErrMemoryParityError):
		exc = 0x08
	case errors.Is(err, modbus.ErrGWPathUnavailable):
		exc = 0x0A
	case errors.Is(err, modbus.ErrGWTargetFailedToRespond):
		exc = 0x0B
	case errors.Is(err, modbus.ErrUnexpectedParameters), errors.Is(err, modbus.ErrConfigurationError):
		// Rejected by the library before I/O; connection untouched.
		return fmt.Errorf("%w: %v", ErrInvalidRequest, err), false
	default:
		// io.EOF, resets, bad unit id, protocol error, dial errors...
		return fmt.Errorf("%w: %v", ErrConnection, err), true
	}
	return &ExceptionError{Code: exc}, false
}
