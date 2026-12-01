//go:build linux

package driver

import (
	"context"
	"fmt"
	"math/rand"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

// TestRTUSerialViaPTY runs the real serial code path: a pty created by socat
// is tunnelled to the RTU bridge, and modbus_rtu opens it at 19200 8E1.
func TestRTUSerialViaPTY(t *testing.T) {
	if _, err := exec.LookPath("socat"); err != nil {
		t.Skip("socat not installed")
	}
	s := startSim(t)
	simserver.LoadPM5500Defaults(s, 10)
	s.SetRaw(10, 3110, 0x4248, 0x0000)
	b := startBridge(t, s)

	link := fmt.Sprintf("/tmp/ems-tty-%d", rand.Int63())
	cmd := exec.Command("socat", "pty,raw,echo=0,link="+link, "tcp:"+b.Addr())
	require.NoError(t, cmd.Start())
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		_ = os.Remove(link)
	})
	require.Eventually(t, func() bool { _, err := os.Stat(link); return err == nil },
		5*time.Second, 20*time.Millisecond, "socat did not create the pty link")

	r, err := New(Options{Type: "modbus_rtu", SerialPort: link, Baud: 19200, DataBits: 8,
		Parity: "even", StopBits: 1, Timeout: 2 * time.Second})
	require.NoError(t, err)
	t.Cleanup(func() { _ = r.Close() })

	for _, fc := range []FunctionCode{FCReadHoldingRegisters, FCReadInputRegisters} {
		w, err := r.ReadRegisters(context.Background(), 10, fc, 3109, 2)
		require.NoError(t, err, "fc %d", fc)
		assert.Equal(t, []uint16{0x4248, 0x0000}, w)
	}
	assert.Zero(t, b.WriteAttempts())
}
