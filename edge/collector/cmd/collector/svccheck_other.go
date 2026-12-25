//go:build !windows

package main

import "github.com/kardianos/service"

// queryServiceRunning asks the service manager (systemd and the like) for the
// state; reading it needs no special rights.
func queryServiceRunning(name string) (bool, error) {
	svc, err := service.New(&program{}, serviceConfig(""))
	if err != nil {
		return false, err
	}
	return runningFromStatus(svc.Status, name)
}
