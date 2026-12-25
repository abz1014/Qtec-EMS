package main

import (
	"errors"
	"os/exec"
	"strings"

	"github.com/kardianos/service"
)

// collectorServiceRunning reports whether the installed collector service is
// running. It only asks for the service state, with the least rights the
// operating system offers, so it also works from a normal (non-administrator)
// terminal. Tests replace it.
var collectorServiceRunning = func() (bool, error) { return queryServiceRunning(serviceName) }

// systemctlIsActive returns the plain answer of "systemctl is-active" for the
// service (systemd only; elsewhere the command is missing and the text is
// empty). Tests replace it.
var systemctlIsActive = func(name string) string {
	out, _ := exec.Command("systemctl", "is-active", name+".service").Output() //nolint:gosec // fixed command, constant unit name
	return string(out)
}

// stillStopping reports whether the answer of "systemctl is-active" says the
// service is on its way down ("deactivating"). The service library maps that
// word to "not installed", which would let a service that still holds the line
// count as free. Like StopPending on Windows, it counts as running.
func stillStopping(isActiveOutput string) bool {
	return strings.HasPrefix(strings.TrimSpace(isActiveOutput), "deactivating")
}

// runningFromStatus turns the answer of the service library into the result of
// collectorServiceRunning (systemd and the like). The library reports a
// "deactivating" service as not installed; that case is checked again.
func runningFromStatus(status func() (service.Status, error), name string) (bool, error) {
	st, err := status()
	if err != nil {
		if errors.Is(err, service.ErrNotInstalled) {
			return stillStopping(systemctlIsActive(name)), nil
		}
		return false, err
	}
	return st == service.StatusRunning, nil
}
