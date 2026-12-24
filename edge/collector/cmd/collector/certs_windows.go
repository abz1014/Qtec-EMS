//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
)

// certsSDDL: full control for the service account (LocalSystem) and
// administrators, nothing inherited from ProgramData (owner answer 118).
const certsSDDL = "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"

// certsDir is the certificates folder, %ProgramData%\QtecEMS\certs.
func certsDir() string {
	base := os.Getenv("ProgramData")
	if base == "" {
		return ""
	}
	return filepath.Join(base, config.CertsDirName)
}

// ensureCertsDir creates dir with restricted rights. An existing folder keeps
// its rights unless relock is set.
func ensureCertsDir(dir string, relock bool) error {
	sd, err := windows.SecurityDescriptorFromString(certsSDDL)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
		return err
	}
	p, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return err
	}
	sa := &windows.SecurityAttributes{SecurityDescriptor: sd}
	sa.Length = uint32(unsafe.Sizeof(*sa))
	err = windows.CreateDirectory(p, sa)
	if err == nil {
		return nil
	}
	if !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		return err
	}
	fi, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !fi.IsDir() {
		return fmt.Errorf("%s is not a real folder (a file or a link)", dir)
	}
	if !relock {
		return nil
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
}
