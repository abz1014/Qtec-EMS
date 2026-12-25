//go:build windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/sys/windows"
)

func dacl(t *testing.T, dir string) string {
	t.Helper()
	sd, err := windows.GetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	require.NoError(t, err)
	return strings.Replace(sd.String(), "D:PAI", "D:P", 1)
}

// standIns records the owner that would be set (a test must not need to be
// elevated) and answers the security read with sddl. DACL changes are real and
// only ever touch temp folders.
func standIns(t *testing.T, sddl *string) (owners *[]string) {
	t.Helper()
	set, read := setNamedSecurity, readSecurity
	t.Cleanup(func() { setNamedSecurity, readSecurity = set, read })
	owners = &[]string{}
	setNamedSecurity = func(name string, typ windows.SE_OBJECT_TYPE, info windows.SECURITY_INFORMATION,
		owner, group *windows.SID, d, sacl *windows.ACL) error {
		if info&windows.OWNER_SECURITY_INFORMATION != 0 {
			require.NotNil(t, owner)
			*owners = append(*owners, name+"="+owner.String())
			info &^= windows.OWNER_SECURITY_INFORMATION
			owner = nil
		}
		if info == 0 {
			return nil
		}
		return set(name, typ, info, owner, group, d, sacl)
	}
	readSecurity = func(string) (*windows.SECURITY_DESCRIPTOR, error) {
		return windows.SecurityDescriptorFromString(*sddl)
	}
	return owners
}

const admins = "S-1-5-32-544"

func TestEnsureCertsDir(t *testing.T) {
	sddl := "O:BA" + certsSDDL
	owners := standIns(t, &sddl)
	t.Setenv("ProgramData", `C:\Somewhere`)
	assert.Equal(t, `C:\Somewhere\QtecEMS\certs`, certsDir())

	dir := filepath.Join(t.TempDir(), "QtecEMS", "certs")
	require.NoError(t, ensureCertsDir(dir, false))
	// only the service account (SYSTEM) and administrators, nothing inherited
	assert.Equal(t, certsSDDL, dacl(t, dir))
	require.NoError(t, ensureCertsDir(dir, false), "existing folder is left alone")

	open := filepath.Join(t.TempDir(), "certs")
	require.NoError(t, os.Mkdir(open, 0o700))
	before := dacl(t, open)
	require.NoError(t, ensureCertsDir(open, false))
	assert.Equal(t, before, dacl(t, open))
	require.NoError(t, ensureCertsDir(open, true))
	assert.Equal(t, certsSDDL, dacl(t, open))
	assert.Contains(t, *owners, open+"="+admins, "install sets the owner too")

	file := filepath.Join(t.TempDir(), "certs")
	require.NoError(t, os.WriteFile(file, nil, 0o600))
	require.Error(t, ensureCertsDir(file, true))
}

// A service start says so when an existing folder is open to others.
func TestEnsureCertsDirWarnsOfOpenFolder(t *testing.T) {
	var sddl string
	owners := standIns(t, &sddl)
	dir := filepath.Join(t.TempDir(), "certs")
	require.NoError(t, os.Mkdir(dir, 0o700))
	for name, c := range map[string]struct {
		sddl string
		open bool
	}{
		"administrators":    {"O:BA" + certsSDDL, false},
		"system owner":      {"O:SY" + certsSDDL, false},
		"owned by a user":   {"O:BU" + certsSDDL, true},
		"users may read":    {"O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;BU)", true},
		"everyone may read": {"O:BAD:P(A;OICI;FR;;;WD)", true},
	} {
		sddl = c.sddl
		err := ensureCertsDir(dir, false)
		if c.open {
			assert.ErrorContains(t, err, "open to others", name)
		} else {
			assert.NoError(t, err, name)
		}
	}
	assert.Empty(t, *owners, "a service start changes nothing")
}
