package main

import (
	"errors"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/sys/windows"
)

func TestPendingStatesCountAsRunning(t *testing.T) {
	for name, st := range map[string]uint32{
		"running": windows.SERVICE_RUNNING, "start pending": windows.SERVICE_START_PENDING,
		"stop pending": windows.SERVICE_STOP_PENDING, "continue pending": windows.SERVICE_CONTINUE_PENDING,
		"pause pending": windows.SERVICE_PAUSE_PENDING, "paused": windows.SERVICE_PAUSED,
	} {
		r, err := runningFromQuery(st, nil)
		require.NoError(t, err, name)
		assert.True(t, r, name)
	}
	r, err := runningFromQuery(windows.SERVICE_STOPPED, nil)
	require.NoError(t, err)
	assert.False(t, r)
}

func TestQueryErrors(t *testing.T) {
	r, err := runningFromQuery(0, windows.ERROR_SERVICE_DOES_NOT_EXIST)
	require.NoError(t, err)
	assert.False(t, r, "not installed is not running")
	r, err = runningFromQuery(0, windows.ERROR_ACCESS_DENIED)
	assert.Error(t, err, "access denied is an error, not an answer")
	assert.False(t, r)
	_, err = runningFromQuery(0, errors.New("other"))
	assert.Error(t, err)
}

// A throwaway name that no service has: the query must say "not installed",
// never touch a real service.
func TestQueryUnknownService(t *testing.T) {
	r, err := queryServiceRunning("QtechEmsNoSuchServiceForTests")
	require.NoError(t, err)
	assert.False(t, r)
}
