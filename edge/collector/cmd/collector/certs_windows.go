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

// Stand-ins in tests: the real calls change or read the security of a folder.
var (
	setNamedSecurity = windows.SetNamedSecurityInfo
	readSecurity     = func(dir string) (*windows.SECURITY_DESCRIPTOR, error) {
		return windows.GetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT,
			windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	}
)

// certsDir is the certificates folder, %ProgramData%\QtecEMS\certs.
func certsDir() string {
	base := os.Getenv("ProgramData")
	if base == "" {
		return ""
	}
	return filepath.Join(base, config.CertsDirName)
}

// ensureCertsDir creates dir with restricted rights. With relock (install) an
// existing folder is locked too and Administrators are made the owner; without
// it (service start) an existing folder is left alone and an error says when it
// is open to others.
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
	created := err == nil
	if created && !relock {
		return nil
	}
	if !created && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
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
		return checkCertsDir(dir)
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	err = setNamedSecurity(dir, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
	if err != nil {
		return err
	}
	// an owner can give itself any right again, whatever the list says
	admins, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return err
	}
	if err := setNamedSecurity(dir, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION, admins, nil, nil, nil); err != nil {
		return fmt.Errorf("cannot make Administrators the owner: %w", err)
	}
	return nil
}

// checkCertsDir reports a folder owned by, or open to, anyone but the service
// account and administrators.
func checkCertsDir(dir string) error {
	sd, err := readSecurity(dir)
	if err != nil {
		return err
	}
	trusted := func(sid *windows.SID) bool {
		return sid.IsWellKnown(windows.WinBuiltinAdministratorsSid) || sid.IsWellKnown(windows.WinLocalSystemSid)
	}
	open := errors.New("the folder is open to others: only SYSTEM and Administrators may own or read it " +
		"(see docs/ops/collector-db-tls.md)")
	owner, _, err := sd.Owner()
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	if owner == nil || !trusted(owner) || dacl == nil {
		return open
	}
	for i := range uint32(dacl.AceCount) {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, i, &ace); err != nil {
			return err
		}
		if ace.Header.AceType == windows.ACCESS_ALLOWED_ACE_TYPE && !trusted((*windows.SID)(unsafe.Pointer(&ace.SidStart))) {
			return open
		}
	}
	return nil
}
