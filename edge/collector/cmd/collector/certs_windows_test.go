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
	return sd.String()
}

func TestEnsureCertsDir(t *testing.T) {
	t.Setenv("ProgramData", `C:\Somewhere`)
	assert.Equal(t, `C:\Somewhere\QtecEMS\certs`, certsDir())

	dir := filepath.Join(t.TempDir(), "QtecEMS", "certs")
	require.NoError(t, ensureCertsDir(dir, false))
	// only the service account (SYSTEM) and administrators, nothing inherited
	assert.Equal(t, certsSDDL, strings.Replace(dacl(t, dir), "D:PAI", "D:P", 1))
	require.NoError(t, ensureCertsDir(dir, false), "existing folder is left alone")

	open := filepath.Join(t.TempDir(), "certs")
	require.NoError(t, os.Mkdir(open, 0o700))
	before := dacl(t, open)
	require.NoError(t, ensureCertsDir(open, false))
	assert.Equal(t, before, dacl(t, open))
	require.NoError(t, ensureCertsDir(open, true))
	assert.Equal(t, certsSDDL, strings.Replace(dacl(t, open), "D:PAI", "D:P", 1))

	file := filepath.Join(t.TempDir(), "certs")
	require.NoError(t, os.WriteFile(file, nil, 0o600))
	require.Error(t, ensureCertsDir(file, true))
}
