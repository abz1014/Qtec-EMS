package driver

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"strconv"
	"time"

	"github.com/simonvetter/modbus"
)

const defaultTimeout = 2 * time.Second

type tcpReader struct {
	url     string
	timeout time.Duration
	client  *modbus.ModbusClient // nil when not connected
	closed  bool
}

func newTCPReader(o Options) (*tcpReader, error) {
	if o.Host == "" {
		return nil, errors.New("driver: host is required")
	}
	if o.Port < 1 || o.Port > 65535 {
		return nil, fmt.Errorf("driver: invalid port %d", o.Port)
	}
	t := o.Timeout
	if t < 0 {
		return nil, errors.New("driver: negative timeout")
	}
	if t == 0 {
		t = defaultTimeout
	}
	return &tcpReader{
		url:     "tcp://" + net.JoinHostPort(o.Host, strconv.Itoa(o.Port)),
		timeout: t,
	}, nil
}

type readResult struct {
	words  []uint16
	err    error
	client *modbus.ModbusClient // nil if dial failed
}

// ReadRegisters implements Reader. It connects lazily, applies the per-request
// timeout (and returns early when ctx is done), and drops the connection on
// any non-exception error so the next call reconnects.
func (r *tcpReader) ReadRegisters(ctx context.Context, unit uint8, fc FunctionCode, wireAddr, count uint16) ([]uint16, error) {
	// Runtime read-only guard: runs before any network I/O.
	if !fc.Valid() {
		return nil, fmt.Errorf("%w: function code %d is not allowed (read-only driver)", ErrInvalidRequest, uint8(fc))
	}
	if count < 1 || count > 125 {
		return nil, fmt.Errorf("%w: count %d out of range 1..125", ErrInvalidRequest, count)
	}
	if uint32(wireAddr)+uint32(count)-1 > 0xFFFF {
		return nil, fmt.Errorf("%w: address range overflows 0xFFFF", ErrInvalidRequest)
	}
	if r.closed {
		return nil, ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return nil, ctxError(err)
	}

	regType := modbus.HOLDING_REGISTER
	if fc == FCReadInputRegisters {
		regType = modbus.INPUT_REGISTER
	}

	// Hand the client to the worker goroutine; it comes back via the result.
	c := r.client
	r.client = nil
	done := make(chan readResult, 1)
	url, timeout := r.url, r.timeout
	go func() {
		if c == nil {
			var err error
			c, err = modbus.NewClient(&modbus.ClientConfiguration{
				URL:     url,
				Timeout: timeout,
				Logger:  log.New(io.Discard, "", 0),
			})
			if err == nil {
				err = c.Open()
			}
			if err != nil {
				if c != nil {
					_ = c.Close()
				}
				done <- readResult{err: err}
				return
			}
		}
		_ = c.SetUnitId(unit)
		w, err := c.ReadRegisters(wireAddr, count, regType)
		done <- readResult{words: w, err: err, client: c}
	}()

	select {
	case res := <-done:
		if res.err == nil {
			r.client = res.client
			return res.words, nil
		}
		out, drop := classify(res.err)
		if drop {
			if res.client != nil {
				_ = res.client.Close()
			}
		} else {
			r.client = res.client
		}
		return nil, out
	case <-ctx.Done():
		// The in-flight request ends within the client timeout; its
		// goroutine then discards the (possibly desynchronised) connection.
		go func() {
			if res := <-done; res.client != nil {
				_ = res.client.Close()
			}
		}()
		return nil, ctxError(ctx.Err())
	}
}

func ctxError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("%w: %w", ErrTimeout, err)
	}
	return err
}

// Close drops the connection. Further reads fail with ErrClosed.
func (r *tcpReader) Close() error {
	r.closed = true
	if r.client == nil {
		return nil
	}
	err := r.client.Close()
	r.client = nil
	return err
}
