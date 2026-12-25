package main

import (
	"errors"
	"testing"

	"github.com/kardianos/service"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestStillStopping(t *testing.T) {
	assert.True(t, stillStopping("deactivating\n"))
	assert.True(t, stillStopping("  deactivating"))
	assert.False(t, stillStopping("inactive\n"))
	assert.False(t, stillStopping("active\n"))
	assert.False(t, stillStopping(""))
}

// The service library calls a "deactivating" systemd service "not installed";
// that must still count as running, like StopPending on Windows.
func TestDeactivatingCountsAsRunningOnSystemd(t *testing.T) {
	orig := systemctlIsActive
	t.Cleanup(func() { systemctlIsActive = orig })

	notInstalled := func() (service.Status, error) { return service.StatusUnknown, service.ErrNotInstalled }
	for out, want := range map[string]bool{"deactivating\n": true, "inactive\n": false, "": false} {
		systemctlIsActive = func(string) string { return out }
		r, err := runningFromStatus(notInstalled, "x")
		require.NoError(t, err, out)
		assert.Equal(t, want, r, "systemctl said %q", out)
	}
	r, err := runningFromStatus(func() (service.Status, error) { return service.StatusRunning, nil }, "x")
	require.NoError(t, err)
	assert.True(t, r)
	r, err = runningFromStatus(func() (service.Status, error) { return service.StatusStopped, nil }, "x")
	require.NoError(t, err)
	assert.False(t, r)
	_, err = runningFromStatus(func() (service.Status, error) { return service.StatusUnknown, errors.New("boom") }, "x")
	assert.Error(t, err)
}
