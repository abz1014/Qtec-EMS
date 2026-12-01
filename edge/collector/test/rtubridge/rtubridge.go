// Package rtubridge is a test double for a serial Modbus gateway. It accepts
// TCP connections that speak Modbus RTU framing (unit, PDU, CRC16), converts
// each request to Modbus/TCP (MBAP) and forwards it to a simserver address,
// then converts the response back to RTU with a fresh CRC.
//
// Fault injection: CorruptNext damages the CRC of the next n responses and
// SetSilent makes the bridge swallow requests without answering. WriteAttempts
// counts requests carrying a Modbus write function code, which a read-only
// client must never emit.
package rtubridge

import (
	"encoding/binary"
	"errors"
	"io"
	"net"
	"sync"
	"sync/atomic"
	"time"
)

const (
	targetTimeout = 5 * time.Second
	// idleGap terminates frames with a function code whose length is unknown.
	idleGap = 30 * time.Millisecond
)

// Bridge is a running RTU-over-TCP to Modbus/TCP converter.
type Bridge struct {
	ln     net.Listener
	target string

	corrupt  atomic.Int64
	silent   atomic.Bool
	writes   atomic.Int64
	requests atomic.Int64

	mu     sync.Mutex
	conns  map[net.Conn]struct{}
	closed bool
	wg     sync.WaitGroup
}

// Start listens on listen (e.g. "127.0.0.1:0") and forwards to the Modbus/TCP
// server at target.
func Start(listen, target string) (*Bridge, error) {
	ln, err := net.Listen("tcp", listen)
	if err != nil {
		return nil, err
	}
	b := &Bridge{ln: ln, target: target, conns: map[net.Conn]struct{}{}}
	b.wg.Add(1)
	go b.acceptLoop()
	return b, nil
}

// Addr returns the bound listen address.
func (b *Bridge) Addr() string { return b.ln.Addr().String() }

// CorruptNext flips the CRC of the next n responses.
func (b *Bridge) CorruptNext(n int) { b.corrupt.Store(int64(n)) }

// SetSilent makes the bridge accept and discard requests without replying.
func (b *Bridge) SetSilent(on bool) { b.silent.Store(on) }

// WriteAttempts counts requests with a write function code (5, 6, 15, 16, 21,
// 22, 23, 24) seen on the RTU side, whether or not they were answered.
func (b *Bridge) WriteAttempts() int { return int(b.writes.Load()) }

// Requests counts every valid RTU request frame received.
func (b *Bridge) Requests() int { return int(b.requests.Load()) }

// Close stops the listener and drops all connections.
func (b *Bridge) Close() {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return
	}
	b.closed = true
	_ = b.ln.Close()
	for c := range b.conns {
		_ = c.Close()
	}
	b.mu.Unlock()
	b.wg.Wait()
}

func (b *Bridge) track(c net.Conn) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return false
	}
	b.conns[c] = struct{}{}
	return true
}

func (b *Bridge) untrack(c net.Conn) {
	b.mu.Lock()
	delete(b.conns, c)
	b.mu.Unlock()
}

func (b *Bridge) acceptLoop() {
	defer b.wg.Done()
	for {
		c, err := b.ln.Accept()
		if err != nil {
			return
		}
		if !b.track(c) {
			_ = c.Close()
			return
		}
		b.wg.Add(1)
		go func() {
			defer b.wg.Done()
			defer b.untrack(c)
			defer func() { _ = c.Close() }()
			b.serve(c)
		}()
	}
}

func (b *Bridge) serve(c net.Conn) {
	var up net.Conn // lazily dialled Modbus/TCP connection
	defer func() {
		if up != nil {
			_ = up.Close()
		}
	}()
	var tid uint16
	for {
		frame, err := readRequest(c)
		if err != nil {
			return
		}
		if len(frame) < 4 || !crcOK(frame) {
			continue // garbage: a real slave stays silent
		}
		b.requests.Add(1)
		unit, pdu := frame[0], frame[1:len(frame)-2]
		if isWrite(pdu[0]) {
			b.writes.Add(1)
		}
		if b.silent.Load() {
			continue
		}
		if up == nil {
			up, err = net.DialTimeout("tcp", b.target, targetTimeout)
			if err != nil {
				up = nil
				continue
			}
		}
		tid++
		resp, err := forward(up, tid, unit, pdu)
		if err != nil {
			_ = up.Close()
			up = nil
			continue
		}
		out := appendCRC(append([]byte{unit}, resp...))
		if b.takeCorrupt() {
			out[len(out)-1] ^= 0xFF
		}
		if _, err := c.Write(out); err != nil {
			return
		}
	}
}

func (b *Bridge) takeCorrupt() bool {
	for {
		n := b.corrupt.Load()
		if n <= 0 {
			return false
		}
		if b.corrupt.CompareAndSwap(n, n-1) {
			return true
		}
	}
}

func isWrite(fc byte) bool {
	switch fc {
	case 5, 6, 15, 16, 21, 22, 23, 24:
		return true
	}
	return false
}

// readRequest reads one RTU request frame (including CRC) from c.
func readRequest(c net.Conn) ([]byte, error) {
	_ = c.SetReadDeadline(time.Time{})
	hdr := make([]byte, 2)
	if _, err := io.ReadFull(c, hdr); err != nil {
		return nil, err
	}
	var rest int
	switch fc := hdr[1]; {
	case fc >= 1 && fc <= 6, fc == 22:
		rest = 6 // 4 data bytes + CRC
	case fc == 15 || fc == 16:
		// addr(2) qty(2) bytecount(1) data(n) CRC(2)
		h := make([]byte, 5)
		if _, err := io.ReadFull(c, h); err != nil {
			return nil, err
		}
		tail := make([]byte, int(h[4])+2)
		if _, err := io.ReadFull(c, tail); err != nil {
			return nil, err
		}
		return append(append(hdr, h...), tail...), nil
	default:
		// Unknown length: take whatever arrives until the line goes idle.
		buf := hdr
		tmp := make([]byte, 256)
		for {
			_ = c.SetReadDeadline(time.Now().Add(idleGap))
			n, err := c.Read(tmp)
			buf = append(buf, tmp[:n]...)
			if err != nil {
				var ne net.Error
				if errors.As(err, &ne) && ne.Timeout() {
					_ = c.SetReadDeadline(time.Time{})
					return buf, nil
				}
				return nil, err
			}
		}
	}
	tail := make([]byte, rest)
	if _, err := io.ReadFull(c, tail); err != nil {
		return nil, err
	}
	return append(hdr, tail...), nil
}

// forward sends pdu to the Modbus/TCP server and returns the response PDU.
func forward(up net.Conn, tid uint16, unit byte, pdu []byte) ([]byte, error) {
	req := make([]byte, 7, 7+len(pdu))
	binary.BigEndian.PutUint16(req[0:], tid)
	binary.BigEndian.PutUint16(req[4:], uint16(1+len(pdu)))
	req[6] = unit
	req = append(req, pdu...)
	_ = up.SetDeadline(time.Now().Add(targetTimeout))
	if _, err := up.Write(req); err != nil {
		return nil, err
	}
	hdr := make([]byte, 7)
	if _, err := io.ReadFull(up, hdr); err != nil {
		return nil, err
	}
	n := int(binary.BigEndian.Uint16(hdr[4:])) - 1
	if n < 1 || n > 253 {
		return nil, errors.New("rtubridge: bad MBAP length")
	}
	body := make([]byte, n)
	if _, err := io.ReadFull(up, body); err != nil {
		return nil, err
	}
	return body, nil
}

// CRC16 computes the Modbus CRC-16 (poly 0xA001, init 0xFFFF).
func CRC16(b []byte) uint16 {
	crc := uint16(0xFFFF)
	for _, x := range b {
		crc ^= uint16(x)
		for i := 0; i < 8; i++ {
			if crc&1 != 0 {
				crc = crc>>1 ^ 0xA001
			} else {
				crc >>= 1
			}
		}
	}
	return crc
}

func appendCRC(b []byte) []byte {
	c := CRC16(b)
	return append(b, byte(c), byte(c>>8)) // low byte first
}

func crcOK(frame []byte) bool {
	n := len(frame)
	c := CRC16(frame[:n-2])
	return frame[n-2] == byte(c) && frame[n-1] == byte(c>>8)
}
