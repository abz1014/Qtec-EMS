package rtubridge

import (
	"net"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

func TestCRC16KnownVector(t *testing.T) {
	// Classic example frame: 01 03 00 00 00 0A -> CRC C5 CD (low, high).
	f := appendCRC([]byte{0x01, 0x03, 0x00, 0x00, 0x00, 0x0A})
	assert.Equal(t, []byte{0x01, 0x03, 0x00, 0x00, 0x00, 0x0A, 0xC5, 0xCD}, f)
	assert.True(t, crcOK(f))
}

func rawRead(t *testing.T, c net.Conn, unit byte, addr, qty uint16) ([]byte, error) {
	t.Helper()
	req := appendCRC([]byte{unit, 3, byte(addr >> 8), byte(addr), byte(qty >> 8), byte(qty)})
	_, err := c.Write(req)
	require.NoError(t, err)
	_ = c.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	buf := make([]byte, 5+2*int(qty))
	n, err := readFull(c, buf)
	return buf[:n], err
}

func readFull(c net.Conn, buf []byte) (int, error) {
	n := 0
	for n < len(buf) {
		m, err := c.Read(buf[n:])
		n += m
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

func TestBridgeConvertsAndInjectsFaults(t *testing.T) {
	s, err := simserver.Start("127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(s.Stop)
	s.SetRaw(10, 1, 0x1234, 0x5678)
	b, err := Start("127.0.0.1:0", s.Addr())
	require.NoError(t, err)
	t.Cleanup(b.Close)
	c, err := net.Dial("tcp", b.Addr())
	require.NoError(t, err)
	t.Cleanup(func() { _ = c.Close() })

	got, err := rawRead(t, c, 10, 0, 2)
	require.NoError(t, err)
	assert.Equal(t, []byte{10, 3, 4, 0x12, 0x34, 0x56, 0x78}, got[:7])
	assert.True(t, crcOK(got))

	b.CorruptNext(1)
	got, err = rawRead(t, c, 10, 0, 2)
	require.NoError(t, err)
	assert.False(t, crcOK(got))
	got, err = rawRead(t, c, 10, 0, 2)
	require.NoError(t, err)
	assert.True(t, crcOK(got))

	b.SetSilent(true)
	_, err = rawRead(t, c, 10, 0, 2)
	require.Error(t, err)
	assert.Equal(t, 4, b.Requests())

	// a write frame is counted (and forwarded; the sim records it too)
	b.SetSilent(false)
	_, err = c.Write(appendCRC([]byte{10, 6, 0, 1, 0, 9}))
	require.NoError(t, err)
	assert.Eventually(t, func() bool { return b.WriteAttempts() == 1 }, time.Second, 10*time.Millisecond)
}
