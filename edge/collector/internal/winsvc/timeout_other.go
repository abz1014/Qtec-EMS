//go:build !windows

package winsvc

import (
	"errors"
	"time"
)

// SetPreshutdownTimeout works only on Windows.
func SetPreshutdownTimeout(_ string, d time.Duration) error {
	if _, err := preshutdownMillis(d); err != nil {
		return err
	}
	return errors.New("winsvc: the pre-shutdown time limit exists only on Windows")
}
