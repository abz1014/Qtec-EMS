package driver

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"strconv"
	"sync"
	"time"

	"github.com/simonvetter/modbus"
)

const defaultTimeout = 2 * time.Second

// inflightMargin is added to the request timeout when waiting for an
// abandoned in-flight operation to release its handle.
const inflightMargin = 500 * time.Millisecond

// closeWait bounds how long Close waits for an abandoned in-flight operation.
// It is deliberately short so shutdown stays prompt even with a long request
// timeout; the worker closes the handle itself when its read ends.
const closeWait = 250 * time.Millisecond

// reader holds at most one open client handle at any time (single-handle
// guarantee). This matters for serial RTU, where a COM port is exclusive: a
// second Open while the first is still held fails with "access denied".
//
// When a read is abandoned (ctx cancelled or Close called) the call returns at
// once, but the worker still owns the client until the library read ends (at
// most the request timeout). That operation stays registered in pending; the
// next ReadRegisters waits for it (bounded by timeout plus inflightMargin)
// before opening a new client, and fails with ErrConnection instead of opening
// a second handle if it is still busy after that bound.
type reader struct {
	conf    modbus.ClientConfiguration // Logger and Timeout filled per connection
	timeout time.Duration

	mu      sync.Mutex
	client  *modbus.ModbusClient // idle connected client; nil when not connected or in flight
	closed  bool
	pending chan struct{} // closed when the in-flight operation released its handle; nil when none
	quit    chan struct{} // closed by Close; lazily created
}

// quitCh returns the quit channel. Callers must hold r.mu.
func (r *reader) quitCh() chan struct{} {
	if r.quit == nil {
		r.quit = make(chan struct{})
	}
	return r.quit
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
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil, ErrClosed
	}
	prev, quit := r.pending, r.quitCh()
	r.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, ctxError(err)
	}

	// Single-handle guarantee: the previous operation must have released its
	// handle before a new one may open.
	if prev != nil {
		wait := time.NewTimer(r.timeout + inflightMargin)
		defer wait.Stop()
		select {
		case <-prev:
		case <-ctx.Done():
			return nil, ctxError(ctx.Err())
		case <-quit:
			return nil, ErrClosed
		case <-wait.C:
			return nil, fmt.Errorf("%w: previous request still holds the connection", ErrConnection)
		}
	}

	regType := modbus.HOLDING_REGISTER
	if fc == FCReadInputRegisters {
		regType = modbus.INPUT_REGISTER
	}

	// Hand the client to the worker goroutine; it comes back via the result.
	fin := make(chan struct{})
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil, ErrClosed
	}
	c := r.client
	r.client = nil
	r.pending = fin
	r.mu.Unlock()
	finish := func() {
		r.mu.Lock()
		if r.pending == fin {
			r.pending = nil
		}
		r.mu.Unlock()
		close(fin)
	}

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

	abandon := func() {
		// The in-flight request ends within the client timeout; the cleanup
		// goroutine then closes the (possibly desynchronised) connection and
		// only afterwards releases pending.
		go func() {
			if res := <-done; res.client != nil {
				_ = res.client.Close()
			}
			finish()
		}()
	}

	select {
	case res := <-done:
		defer finish()
		if res.err == nil {
			return r.keep(res.client, res.words)
		}
		out, drop := classify(res.err)
		if drop {
			if res.client != nil {
				_ = res.client.Close()
			}
		} else if _, err := r.keep(res.client, nil); err != nil {
			return nil, err
		}
		return nil, out
	case <-ctx.Done():
		abandon()
		return nil, ctxError(ctx.Err())
	case <-quit:
		abandon()
		return nil, ErrClosed
	}
}

// keep stores c as the idle client, or closes it when the reader was closed
// meanwhile.
func (r *reader) keep(c *modbus.ModbusClient, words []uint16) ([]uint16, error) {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		if c != nil {
			_ = c.Close()
		}
		return nil, ErrClosed
	}
	r.client = c
	r.mu.Unlock()
	return words, nil
}

func ctxError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("%w: %w", ErrTimeout, err)
	}
	return err
}

// Close drops the connection. Further reads fail with ErrClosed. A read in
// flight on another goroutine is abandoned (it returns ErrClosed). Close then
// waits briefly (at most closeWait, never more than the request timeout plus
// margin) for it to release its handle; if the library read is still blocked,
// the abandoned worker closes the handle as soon as that read ends, and any
// later ReadRegisters on a new reader is the caller's concern.
func (r *reader) Close() error {
	r.mu.Lock()
	if !r.closed {
		r.closed = true
		close(r.quitCh())
	}
	c, p := r.client, r.pending
	r.client = nil
	r.mu.Unlock()

	var err error
	if c != nil {
		err = c.Close()
	}
	if p != nil {
		wait := time.NewTimer(min(closeWait, r.timeout+inflightMargin))
		defer wait.Stop()
		select {
		case <-p:
		case <-wait.C:
		}
	}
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
