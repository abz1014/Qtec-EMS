package winsvc

import (
	"errors"
	"testing"
	"time"
	"unsafe"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/sys/windows"
)

func TestSetPreshutdownTimeout(t *testing.T) {
	realOpen, realChange := openService, changeConfig
	t.Cleanup(func() { openService, changeConfig = realOpen, realChange })

	var opened string
	var closed int
	var level, millis uint32
	openService = func(name string) (windows.Handle, func(), error) {
		opened = name
		return windows.Handle(7), func() { closed++ }, nil
	}
	changeConfig = func(h windows.Handle, l uint32, info *byte) error {
		assert.EqualValues(t, 7, h)
		level, millis = l, (*preshutdownInfo)(unsafe.Pointer(info)).timeoutMillis
		return nil
	}
	require.NoError(t, SetPreshutdownTimeout("SomeService", 90*time.Second))
	assert.Equal(t, "SomeService", opened)
	assert.EqualValues(t, windows.SERVICE_CONFIG_PRESHUTDOWN_INFO, level)
	assert.EqualValues(t, 90000, millis)
	assert.Equal(t, 1, closed)

	changeConfig = func(windows.Handle, uint32, *byte) error { return windows.ERROR_ACCESS_DENIED }
	assert.ErrorIs(t, SetPreshutdownTimeout("SomeService", time.Minute), windows.ERROR_ACCESS_DENIED)
	assert.Equal(t, 2, closed)

	openService = func(string) (windows.Handle, func(), error) {
		return 0, nil, windows.ERROR_SERVICE_DOES_NOT_EXIST
	}
	err := SetPreshutdownTimeout("Missing", time.Minute)
	assert.True(t, errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST), err)

	assert.Error(t, SetPreshutdownTimeout("SomeService", 0))
}
