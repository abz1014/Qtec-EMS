package winsvc

import (
	"fmt"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// preshutdownInfo is the Win32 SERVICE_PRESHUTDOWN_INFO structure.
type preshutdownInfo struct {
	timeoutMillis uint32
}

// changeConfig is windows.ChangeServiceConfig2; tests replace openService and
// it, so that no real service is changed.
var (
	changeConfig = windows.ChangeServiceConfig2
	openService  = openForConfig
)

// SetPreshutdownTimeout sets how long Windows waits for the installed service
// name after the pre-shutdown notice. It needs administrator rights. Windows
// keeps the value with the service; it applies from the next service start.
func SetPreshutdownTimeout(name string, d time.Duration) error {
	ms, err := preshutdownMillis(d)
	if err != nil {
		return err
	}
	h, closeService, err := openService(name)
	if err != nil {
		return fmt.Errorf("winsvc: open service %q: %w", name, err)
	}
	defer closeService()
	info := preshutdownInfo{timeoutMillis: ms}
	if err := changeConfig(h, windows.SERVICE_CONFIG_PRESHUTDOWN_INFO, (*byte)(unsafe.Pointer(&info))); err != nil {
		return fmt.Errorf("winsvc: set pre-shutdown time limit of %q: %w", name, err)
	}
	return nil
}

func openForConfig(name string) (windows.Handle, func(), error) {
	namePtr, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return 0, nil, err
	}
	m, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return 0, nil, err
	}
	h, err := windows.OpenService(m, namePtr, windows.SERVICE_CHANGE_CONFIG)
	if err != nil {
		_ = windows.CloseServiceHandle(m)
		return 0, nil, err
	}
	return h, func() {
		_ = windows.CloseServiceHandle(h)
		_ = windows.CloseServiceHandle(m)
	}, nil
}
