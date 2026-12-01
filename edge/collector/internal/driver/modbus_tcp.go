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

type reader struct {
	conf    modbus.ClientConfiguration // Logger and Timeout filled per connection
	timeout time.Duration
	client  *modbus.ModbusClient // nil when not connected
	closed  bool
}

func newTCPReader(o Options) (*reader, error) {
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
		conf:    modbus.ClientConfiguration{URL: "tcp://" + net.JoinHostPort(o.Host, strconv.Itoa(o.Port))},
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
func (r *reader) ReadRegisters(ctx context.Context, unit uint8, fc FunctionCode, wireAddr, count uint16) ([]uint16, error) {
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
	conf, timeout := r.conf, r.timeout
	go func() {
		if c == nil {
			var err error
			conf.Timeout = timeout
			conf.Logger = log.New(io.Discard, "", 0)
			c, err = modbus.NewClient(&conf)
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
func (r *reader) Close() error {
	r.closed = true
	if r.client == nil {
		return nil
	}
	err := r.client.Close()
	r.client = nil
	return err
}

func resolveTimeout(t time.Duration) (time.Duration, error) {
	if t < 0 {
		return 0, errors.New("driver: negative timeout")
	}
	if t == 0 {
		return defaultTimeout, nil
	}
	return t, nil
}
