//go:build !windows

package winsvc

import (
	"time"

	"github.com/kardianos/service"
)

// Run is s.Run(): pre-shutdown exists only on Windows.
func Run(s service.Service, _ string, _ service.Interface, _ time.Duration) error {
	return s.Run()
}
