package config

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// F-12b (owner answer G5): two entries that reach the same IP address are a
// warning, never an error; a failed lookup is a note; nothing blocks.

func tcpConn(id, host string, port int) Connection {
	return Connection{ID: id, Type: TypeModbusTCP, Host: host, Port: port}
}

func fakeLookup(table map[string][]string) LookupFunc {
	return func(_ context.Context, host string) ([]string, error) {
		if a, ok := table[host]; ok {
			return a, nil
		}
		return nil, errors.New("no such host")
	}
}

func check(t *testing.T, lookup LookupFunc, conns ...Connection) ([]string, []string) {
	t.Helper()
	c := &Config{Connections: conns}
	return c.CheckSharedAddresses(context.Background(), lookup, time.Second)
}

func TestSharedAddressTwoNamesOneIP(t *testing.T) {
	lookup := fakeLookup(map[string][]string{
		"gateway-a": {"192.0.2.10"}, "gateway-b": {"192.0.2.10"}, "gateway-c": {"192.0.2.11"},
	})
	warnings, notes := check(t, lookup,
		tcpConn("a", "gateway-a", 502), tcpConn("b", "gateway-b", 502), tcpConn("c", "gateway-c", 502))
	require.Len(t, warnings, 1)
	assert.Contains(t, warnings[0], `"a" (port 502) and "b" (port 502)`)
	assert.NotContains(t, warnings[0], "192.0.2", "no address in the message")
	assert.Empty(t, notes)
}

func TestSharedAddressNameAndLiteral(t *testing.T) {
	warnings, _ := check(t, fakeLookup(map[string][]string{"gateway-a": {"192.0.2.10"}}),
		tcpConn("a", "gateway-a", 502), tcpConn("b", "192.0.2.10", 503))
	require.Len(t, warnings, 1)
}

func TestSharedAddressDifferentAndSerialAreQuiet(t *testing.T) {
	warnings, notes := check(t, fakeLookup(nil),
		tcpConn("a", "192.0.2.10", 502), tcpConn("b", "192.0.2.11", 502),
		Connection{ID: "s", Type: TypeModbusRTU, SerialPort: "COM3"})
	assert.Empty(t, warnings)
	assert.Empty(t, notes)
}

func TestSharedAddressFailedLookupIsANote(t *testing.T) {
	warnings, notes := check(t, fakeLookup(nil),
		tcpConn("a", "gateway-a", 502), tcpConn("b", "192.0.2.10", 502))
	assert.Empty(t, warnings)
	require.Len(t, notes, 1)
	assert.Contains(t, notes[0], `"a"`)
}

func TestSharedAddressSlowLookupGivesUp(t *testing.T) {
	release := make(chan struct{})
	defer close(release)
	// ignores its context, like a resolver call that cannot be cancelled
	stuck := func(context.Context, string) ([]string, error) {
		<-release
		return nil, nil
	}
	c := &Config{Connections: []Connection{tcpConn("a", "gateway-a", 502), tcpConn("b", "gateway-b", 502)}}
	start := time.Now()
	warnings, notes := c.CheckSharedAddresses(context.Background(), stuck, 50*time.Millisecond)
	assert.Less(t, time.Since(start), time.Second)
	assert.Empty(t, warnings)
	assert.Len(t, notes, 2)
}

func TestSharedAddressOneEntryWithTwoEqualAnswers(t *testing.T) {
	warnings, _ := check(t, fakeLookup(map[string][]string{
		"gateway-a": {"192.0.2.10", "192.0.2.10"}, "gateway-b": {"192.0.2.11"},
	}), tcpConn("a", "gateway-a", 502), tcpConn("b", "gateway-b", 502))
	assert.Empty(t, warnings, "an entry is not compared with itself")
}

func TestSharedAddressRTUOverTCPIsCompared(t *testing.T) {
	b := tcpConn("b", "192.0.2.10", 503)
	b.Type = TypeModbusRTUOverTCP
	warnings, _ := check(t, fakeLookup(nil), tcpConn("a", "192.0.2.10", 502), b)
	require.Len(t, warnings, 1)
}
