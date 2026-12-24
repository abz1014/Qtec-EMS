package main

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/sys/windows/svc"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/winsvc"
)

// preShutdown runs the real program under the service handler and sends it the
// pre-shutdown notice. No service is installed or touched.
func preShutdown(t *testing.T, p *program) {
	t.Helper()
	r := make(chan svc.ChangeRequest, 1)
	r <- svc.ChangeRequest{Cmd: svc.PreShutdown}
	specific, code := winsvc.NewHandler(nil, p, stopWait).Execute(nil, r, make(chan svc.Status, 16))
	assert.False(t, specific)
	assert.Zero(t, code)
}

func TestPreShutdownStopsTheCollectorCleanly(t *testing.T) {
	r := &fakeRunner{started: make(chan struct{}), delay: 50 * time.Millisecond}
	p, buf := testProgram(r)
	preShutdown(t, p)
	assert.True(t, r.stopped.Load(), "the notice waits for Run to return")
	assert.Contains(t, buf.String(), "collector stopped")
	require.NoError(t, p.Stop(nil), "a stop after pre-shutdown does no harm")
}

func TestPreShutdownGivesUpAfterTheStopWait(t *testing.T) {
	r := &fakeRunner{started: make(chan struct{}), delay: stopWait + 500*time.Millisecond}
	p, buf := testProgram(r)
	start := time.Now()
	preShutdown(t, p)
	assert.GreaterOrEqual(t, time.Since(start), stopWait)
	assert.False(t, r.stopped.Load())
	assert.Contains(t, buf.String(), "did not stop within the grace period")
	require.Eventually(t, r.stopped.Load, 5*time.Second, 50*time.Millisecond)
}
