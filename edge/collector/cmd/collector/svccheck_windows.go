package main

import (
	"errors"

	"golang.org/x/sys/windows"
)

// stateIsRunning: any state except stopped counts as running, so a service that
// is still starting, stopping or continuing is never treated as free.
func stateIsRunning(state uint32) bool { return state != windows.SERVICE_STOPPED }

// runningFromQuery turns the answer of the service manager into the result of
// collectorServiceRunning. A service that is not installed is not running.
func runningFromQuery(state uint32, err error) (bool, error) {
	if err != nil {
		if errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
			return false, nil
		}
		return false, err
	}
	return stateIsRunning(state), nil
}

// queryServiceRunning opens the service manager with SC_MANAGER_CONNECT and the
// service with SERVICE_QUERY_STATUS only: no right to start, stop or change it.
func queryServiceRunning(name string) (bool, error) {
	m, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return false, err
	}
	defer func() { _ = windows.CloseServiceHandle(m) }()
	n, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return false, err
	}
	h, err := windows.OpenService(m, n, windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return runningFromQuery(0, err)
	}
	defer func() { _ = windows.CloseServiceHandle(h) }()
	var st windows.SERVICE_STATUS
	if err := windows.QueryServiceStatus(h, &st); err != nil {
		return false, err
	}
	return runningFromQuery(st.CurrentState, nil)
}
