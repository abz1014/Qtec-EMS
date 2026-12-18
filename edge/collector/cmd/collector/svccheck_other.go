//go:build !windows

package main

import (
	"errors"

	"github.com/kardianos/service"
)

// queryServiceRunning asks the service manager (systemd and the like) for the
// state; reading it needs no special rights.
func queryServiceRunning(string) (bool, error) {
	svc, err := service.New(&program{}, serviceConfig(""))
	if err != nil {
		return false, err
	}
	st, err := svc.Status()
	if err != nil {
		if errors.Is(err, service.ErrNotInstalled) {
			return false, nil
		}
		return false, err
	}
	return st == service.StatusRunning, nil
}
