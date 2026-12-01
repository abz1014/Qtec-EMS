package driver

import (
	"context"
	"errors"
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// silentServer accepts connections and never answers, counting how many are
// open at once (a stand-in for the exclusive COM port).
type silentServer struct {
	ln       net.Listener
	open     atomic.Int32
	max      atomic.Int32
	accepted atomic.Int32
	wg       sync.WaitGroup
}

func startSilentServer(t *testing.T) *silentServer {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	s := &silentServer{ln: ln}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			s.accepted.Add(1)
			// Allow the server side to notice an EOF from a handle the client
			// just closed; a handle genuinely still held outlives this grace.
			for i := 0; i < 40 && s.open.Load() > 0; i++ {
				time.Sleep(5 * time.Millisecond)
			}
			n := s.open.Add(1)
			for {
				m := s.max.Load()
				if n <= m || s.max.CompareAndSwap(m, n) {
					break
				}
			}
			s.wg.Add(1)
			go func() {
				defer s.wg.Done()
				defer func() { _ = c.Close() }()
				buf := make([]byte, 256)
				for {
					if _, err := c.Read(buf); err != nil {
						s.open.Add(-1)
						return
					}
				}
			}()
		}
	}()
	t.Cleanup(func() { _ = ln.Close(); s.wg.Wait() })
	return s
}

func TestCancelledReadNeverLeavesTwoHandles(t *testing.T) {
	s := startSilentServer(t)
	const timeout = 600 * time.Millisecond
	r := newRTUOverTCP(t, s.ln.Addr().String(), timeout)

	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := r.ReadRegisters(ctx, 10, FCReadHoldingRegisters, 0, 1)
	require.Error(t, err)
	assert.Less(t, time.Since(start), timeout, "cancel returns promptly")

	// Immediately read again: must wait for the first handle to close.
	_, err = r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.Error(t, err)
	assert.True(t, errorsIsAny(err, ErrTimeout, ErrConnection), "got %v", err)

	assert.LessOrEqual(t, s.max.Load(), int32(1), "never two concurrent connections")
	assert.Equal(t, int32(2), s.accepted.Load(), "second read ran on its own connection after the first closed")
}

func TestStuckPreviousReadDoesNotOpenSecondHandle(t *testing.T) {
	s := startSilentServer(t)
	r := newRTUOverTCP(t, s.ln.Addr().String(), 50*time.Millisecond).(*reader)
	r.pending = make(chan struct{}) // an operation that never releases

	start := time.Now()
	_, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.ErrorIs(t, err, ErrConnection)
	assert.Less(t, time.Since(start), 50*time.Millisecond+inflightMargin+300*time.Millisecond)
	assert.Zero(t, s.accepted.Load(), "no handle opened")
}

func TestCloseDuringInflightRead(t *testing.T) {
	s := startSilentServer(t)
	const timeout = 400 * time.Millisecond
	r := newRTUOverTCP(t, s.ln.Addr().String(), timeout)

	errc := make(chan error, 1)
	go func() {
		_, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
		errc <- err
	}()
	require.Eventually(t, func() bool { return s.accepted.Load() == 1 }, 2*time.Second, 5*time.Millisecond)

	start := time.Now()
	_ = r.Close()
	assert.Less(t, time.Since(start), timeout+inflightMargin+300*time.Millisecond)

	select {
	case err := <-errc:
		require.ErrorIs(t, err, ErrClosed)
	case <-time.After(2 * time.Second):
		t.Fatal("read did not return after Close")
	}
	require.Eventually(t, func() bool { return s.open.Load() == 0 }, 2*time.Second, 10*time.Millisecond, "handle closed")
	_, err := r.ReadRegisters(context.Background(), 10, FCReadHoldingRegisters, 0, 1)
	require.ErrorIs(t, err, ErrClosed)
}

func errorsIsAny(err error, targets ...error) bool {
	for _, t := range targets {
		if assert.ObjectsAreEqual(true, errors.Is(err, t)) {
			return true
		}
	}
	return false
}
