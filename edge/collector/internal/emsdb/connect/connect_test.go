package connect

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
)

const sentinel = "SENTINEL-PW-123"

func TestPGDSNHasNoPassword(t *testing.T) {
	dsn := pgKeywordDSN(config.Source{Host: "h", Port: 5432, Name: "ems", User: "u'x", SSLMode: "prefer"})
	require.Contains(t, dsn, "host='h'")
	require.Contains(t, dsn, `user='u\'x'`)
	require.NotContains(t, dsn, "password")
}

func TestPGUnreachableErrorHasNoPassword(t *testing.T) {
	p, err := OpenPG(context.Background(), config.Source{
		Host: "127.0.0.1", Port: 1, Name: "ems", User: "u", SSLMode: "disable", ConnectTimeout: time.Second,
	}, sentinel)
	require.NoError(t, err)
	defer p.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err = p.Ping(ctx)
	require.Error(t, err)
	require.NotContains(t, err.Error(), sentinel)
	require.NotContains(t, p.String(), sentinel)
	require.NotContains(t, p.Scrub(fmt.Errorf("driver says %s", sentinel)).Error(), sentinel)
}

func TestMSSQLConfigSQLAuth(t *testing.T) {
	cfg, err := MSSQLConfig(config.Target{
		Host: "sql.example.com", Instance: "SQLEXPRESS", Name: "ems", Auth: config.AuthSQL,
		User: "ems_sync", Encrypt: true, ConnectTimeout: 5 * time.Second,
	}, sentinel)
	require.NoError(t, err)
	require.Equal(t, "ems_sync", cfg.User)
	require.Equal(t, sentinel, cfg.Password)
	require.Equal(t, "SQLEXPRESS", cfg.Instance)
	require.Equal(t, "ems", cfg.Database)
	require.False(t, cfg.TrustServerCertificate)
	require.NotNil(t, cfg.TLSConfig, "encrypt=true builds a TLS config")
}

func TestMSSQLConfigTrustAndPort(t *testing.T) {
	cfg, err := MSSQLConfig(config.Target{
		Host: "localhost", Port: 1444, Name: "ems", Auth: config.AuthSQL, User: "u",
		Encrypt: true, TrustServerCertificate: true,
	}, "x")
	require.NoError(t, err)
	require.True(t, cfg.TrustServerCertificate)
	require.EqualValues(t, 1444, cfg.Port)
}

func TestMSSQLConfigWindowsAuth(t *testing.T) {
	cfg, err := MSSQLConfig(config.Target{Host: "localhost", Name: "ems", Auth: config.AuthWindows, Encrypt: true}, "")
	if runtime.GOOS != "windows" {
		require.ErrorContains(t, err, "Windows only")
		return
	}
	require.NoError(t, err)
	require.Empty(t, cfg.User, "integrated security: no user")
	require.Empty(t, cfg.Password)
}

func TestMSSQLUnreachableErrorHasNoPassword(t *testing.T) {
	m, err := OpenMSSQL(config.Target{
		Host: "127.0.0.1", Port: 1, Name: "ems", Auth: config.AuthSQL, User: "u",
		Encrypt: false, ConnectTimeout: time.Second,
	}, sentinel)
	require.NoError(t, err)
	defer func() { _ = m.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err = m.Ping(ctx)
	require.Error(t, err)
	require.NotContains(t, err.Error(), sentinel)
	require.NotContains(t, m.String(), sentinel)
	require.NotContains(t, m.Scrub(errors.New("echo "+sentinel)).Error(), sentinel)
}
