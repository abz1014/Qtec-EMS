package simserver

import (
	"sync"
	"testing"
	"time"

	"github.com/simonvetter/modbus"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func client(t *testing.T, s *Server, unit uint8) *modbus.ModbusClient {
	t.Helper()
	c, err := modbus.NewClient(&modbus.ClientConfiguration{URL: "tcp://" + s.Addr(), Timeout: 2 * time.Second})
	require.NoError(t, err)
	require.NoError(t, c.Open())
	require.NoError(t, c.SetUnitId(unit))
	t.Cleanup(func() { _ = c.Close() })
	return c
}

func TestStartAddrAndStop(t *testing.T) {
	s, err := Start("127.0.0.1:0")
	require.NoError(t, err)
	assert.NotContains(t, s.Addr(), ":0")
	s.Stop()
	s.Stop() // idempotent
}

func TestRegistersAreOneBased(t *testing.T) {
	s, err := Start("127.0.0.1:0")
	require.NoError(t, err)
	defer s.Stop()
	s.SetFloat32(10, 3110, 50)
	s.SetInt64(10, 3204, 1234567)
	c := client(t, s, 10)

	w, err := c.ReadRegisters(3109, 2, modbus.HOLDING_REGISTER)
	require.NoError(t, err)
	assert.Equal(t, []uint16{0x4248, 0}, w)
	w, err = c.ReadRegisters(3203, 4, modbus.INPUT_REGISTER)
	require.NoError(t, err)
	assert.Equal(t, []uint16{0, 0, 0x0012, 0xD687}, w)
	// unset reads as zero
	w, err = c.ReadRegisters(0, 2, modbus.HOLDING_REGISTER)
	require.NoError(t, err)
	assert.Equal(t, []uint16{0, 0}, w)

	reqs := s.Requests()
	require.Len(t, reqs, 3)
	assert.Equal(t, uint16(3110), reqs[0].Addr)
	assert.Equal(t, uint8(4), reqs[1].FC)
	assert.False(t, reqs[0].Time.IsZero())
}

func TestPM5500Defaults(t *testing.T) {
	s, err := Start("127.0.0.1:0")
	require.NoError(t, err)
	defer s.Stop()
	LoadPM5500Defaults(s, 10)
	c := client(t, s, 10)
	w, err := c.ReadRegisters(2999, 112, modbus.HOLDING_REGISTER)
	require.NoError(t, err)
	assert.Equal(t, uint16(0x4248), w[110]) // freq
	assert.Equal(t, uint16(0x3F6B), w[3083-2999])
	assert.Equal(t, uint16(0x851F), w[3083-2999+1])
	w, err = c.ReadRegisters(3763, 8, modbus.HOLDING_REGISTER)
	require.NoError(t, err)
	assert.Equal(t, uint16(0x4140), w[6]) // peak 12.0
}

func TestWritesRefusedAndCounted(t *testing.T) {
	s, err := Start("127.0.0.1:0")
	require.NoError(t, err)
	defer s.Stop()
	s.SetRaw(10, 1, 7)
	c := client(t, s, 10)
	require.Error(t, c.WriteRegister(0, 99))
	require.Error(t, c.WriteRegisters(0, []uint16{1, 2}))
	require.Error(t, c.WriteCoil(0, true))
	assert.Equal(t, 3, s.WriteAttempts())
	w, err := c.ReadRegisters(0, 1, modbus.HOLDING_REGISTER)
	require.NoError(t, err)
	assert.Equal(t, []uint16{7}, w)
}

func TestMaxInFlightConcurrentClients(t *testing.T) {
	s, err := Start("127.0.0.1:0")
	require.NoError(t, err)
	defer s.Stop()
	s.SetRaw(10, 1, 1)
	s.SetDelay(200 * time.Millisecond)

	var wg sync.WaitGroup
	for i := 0; i < 3; i++ {
		c := client(t, s, 10)
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := c.ReadRegisters(0, 1, modbus.HOLDING_REGISTER)
			assert.NoError(t, err)
		}()
	}
	wg.Wait()
	assert.Equal(t, 3, s.MaxInFlight())

	// sequential single client never exceeds 1 more than before
	s2, err := Start("127.0.0.1:0")
	require.NoError(t, err)
	defer s2.Stop()
	s2.SetRaw(10, 1, 1)
	c := client(t, s2, 10)
	for i := 0; i < 3; i++ {
		_, err := c.ReadRegisters(0, 1, modbus.HOLDING_REGISTER)
		require.NoError(t, err)
	}
	assert.Equal(t, 1, s2.MaxInFlight())
}

func TestStopReleasesSilentHandler(t *testing.T) {
	s, err := Start("127.0.0.1:0")
	require.NoError(t, err)
	s.SetUnitMode(5, Silent)
	c := client(t, s, 5)
	done := make(chan struct{})
	go func() { _, _ = c.ReadRegisters(0, 1, modbus.HOLDING_REGISTER); close(done) }()
	time.Sleep(100 * time.Millisecond)
	s.Stop()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("client not released after Stop")
	}
}
