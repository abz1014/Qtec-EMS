package tcpproxy

import (
	"io"
	"net"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func startEcho(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	var wg sync.WaitGroup
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				defer func() { _ = c.Close() }()
				_, _ = io.Copy(c, c)
			}()
		}
	}()
	t.Cleanup(func() { _ = ln.Close() })
	return ln.Addr().String()
}

func roundTrip(t *testing.T, c net.Conn, msg string) {
	t.Helper()
	_ = c.SetDeadline(time.Now().Add(2 * time.Second))
	_, err := c.Write([]byte(msg))
	require.NoError(t, err)
	buf := make([]byte, len(msg))
	_, err = io.ReadFull(c, buf)
	require.NoError(t, err)
	require.Equal(t, msg, string(buf))
}

func expectClosed(t *testing.T, c net.Conn, within time.Duration) {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(within))
	start := time.Now()
	_, err := c.Read(make([]byte, 1))
	require.Error(t, err)
	if ne, ok := err.(net.Error); ok {
		require.False(t, ne.Timeout(), "read timed out instead of closing")
	}
	require.Less(t, time.Since(start), within)
}

func TestPassesWhileEnabled(t *testing.T) {
	p, err := Start("127.0.0.1:0", startEcho(t))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, p.Close()) })
	require.True(t, p.Enabled())
	c, err := net.Dial("tcp", p.Addr())
	require.NoError(t, err)
	defer func() { _ = c.Close() }()
	roundTrip(t, c, "hello")
	roundTrip(t, c, "world")
}

func TestDisableSeversExisting(t *testing.T) {
	p, err := Start("127.0.0.1:0", startEcho(t))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, p.Close()) })
	c, err := net.Dial("tcp", p.Addr())
	require.NoError(t, err)
	defer func() { _ = c.Close() }()
	roundTrip(t, c, "x")
	p.SetEnabled(false)
	require.False(t, p.Enabled())
	expectClosed(t, c, 100*time.Millisecond)
}

func TestDisabledClosesNewAndReenable(t *testing.T) {
	p, err := Start("127.0.0.1:0", startEcho(t))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, p.Close()) })
	p.SetEnabled(false)
	c, err := net.Dial("tcp", p.Addr())
	if err == nil {
		defer func() { _ = c.Close() }()
		expectClosed(t, c, 200*time.Millisecond)
	}
	p.SetEnabled(true)
	c2, err := net.Dial("tcp", p.Addr())
	require.NoError(t, err)
	defer func() { _ = c2.Close() }()
	roundTrip(t, c2, "back")
}

func TestCloseAndRestartNoLeak(t *testing.T) {
	echo := startEcho(t)
	time.Sleep(50 * time.Millisecond)
	before := runtime.NumGoroutine()

	p, err := Start("127.0.0.1:0", echo)
	require.NoError(t, err)
	addr := p.Addr()
	var conns []net.Conn
	for i := 0; i < 5; i++ {
		c, err := net.Dial("tcp", addr)
		require.NoError(t, err)
		roundTrip(t, c, "a")
		conns = append(conns, c)
	}
	require.NoError(t, p.Close())
	for _, c := range conns {
		expectClosed(t, c, 200*time.Millisecond)
		_ = c.Close()
	}
	_, err = net.DialTimeout("tcp", addr, 200*time.Millisecond)
	require.Error(t, err)

	p2, err := Start("127.0.0.1:0", echo)
	require.NoError(t, err)
	c, err := net.Dial("tcp", p2.Addr())
	require.NoError(t, err)
	roundTrip(t, c, "new")
	_ = c.Close()
	require.NoError(t, p2.Close())

	deadline := time.Now().Add(3 * time.Second)
	for runtime.NumGoroutine() > before && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	require.LessOrEqual(t, runtime.NumGoroutine(), before, "goroutine leak")
}

func TestConcurrentToggle(t *testing.T) {
	p, err := Start("127.0.0.1:0", startEcho(t))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, p.Close()) })
	var wg sync.WaitGroup
	stop := make(chan struct{})
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for j := 0; j < 200; j++ {
				p.SetEnabled((i+j)%2 == 0)
				_ = p.Enabled()
			}
		}(i)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			if c, err := net.Dial("tcp", p.Addr()); err == nil {
				_ = c.SetDeadline(time.Now().Add(20 * time.Millisecond))
				_, _ = c.Write([]byte("z"))
				_, _ = c.Read(make([]byte, 1))
				_ = c.Close()
			}
		}
	}()
	time.Sleep(100 * time.Millisecond)
	close(stop)
	wg.Wait()
	p.SetEnabled(true)
	c, err := net.Dial("tcp", p.Addr())
	require.NoError(t, err)
	defer func() { _ = c.Close() }()
	roundTrip(t, c, "ok")
}
