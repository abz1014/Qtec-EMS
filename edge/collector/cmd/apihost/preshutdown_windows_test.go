package main

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/sys/windows/svc"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/winsvc"
)

// sendNotice runs the real program under the service handler and sends it one
// notice. No service is installed or touched.
func sendNotice(t *testing.T, p *program, out *syncBuf, waitFor string) {
	t.Helper()
	r := make(chan svc.ChangeRequest)
	changes := make(chan svc.Status, 16)
	done := make(chan uint32, 1)
	go func() {
		_, code := winsvc.NewHandler(nil, p, p.stopWait).Execute(nil, r, changes)
		done <- code
	}()
	require.Eventually(t, func() bool { return strings.Contains(out.String(), waitFor) }, 5*time.Second, 20*time.Millisecond)
	r <- svc.ChangeRequest{Cmd: svc.PreShutdown}
	select {
	case code := <-done:
		assert.Zero(t, code)
	case <-time.After(20 * time.Second):
		t.Fatal("the handler did not return")
	}
}

func TestPreShutdownClosesTheAPICleanly(t *testing.T) {
	p, out, exitCode := fakeProgram(t, "graceful", 10*time.Second)
	sendNotice(t, p, out, "fake-api up")
	assert.Contains(t, out.String(), "fake-api closed cleanly")
	assert.EqualValues(t, -1, exitCode.Load())

	require.NoError(t, p.Stop(nil), "a stop after pre-shutdown does no harm")
	assert.EqualValues(t, -1, exitCode.Load())
}

func TestPreShutdownKillsAStuckAPIAfterTheGracePeriod(t *testing.T) {
	p, out, exitCode := fakeProgram(t, "stubborn", 800*time.Millisecond)
	start := time.Now()
	sendNotice(t, p, out, "api started")
	assert.GreaterOrEqual(t, time.Since(start), 700*time.Millisecond)
	assert.Contains(t, out.String(), "did not stop within the grace period")
	assert.EqualValues(t, -1, exitCode.Load())
}
