package pg

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgproto3"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
)

// throwaway CA plus a server certificate for localhost, made at test time.
func makeCerts(t *testing.T, dir, name string) (caPath string, srv tls.Certificate) {
	t.Helper()
	caKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	caTpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test ca"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	caDER, err := x509.CreateCertificate(rand.Reader, caTpl, caTpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	caCert, _ := x509.ParseCertificate(caDER)
	caPath = filepath.Join(dir, name+"-ca.pem")
	if err := os.WriteFile(caPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tpl := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: name},
		DNSNames:  []string{name},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, tpl, caCert, &k.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	return caPath, tls.Certificate{Certificate: [][]byte{der}, PrivateKey: k}
}

// fakePG is a minimal TLS PostgreSQL server: SSLRequest -> TLS -> trust auth.
func fakePG(t *testing.T, cert tls.Certificate) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer func() { _ = c.Close() }()
				_ = c.SetDeadline(time.Now().Add(5 * time.Second))
				be := pgproto3.NewBackend(c, c)
				if _, err := be.ReceiveStartupMessage(); err != nil {
					return
				}
				_, _ = c.Write([]byte{'S'})
				tc := tls.Server(c, &tls.Config{Certificates: []tls.Certificate{cert}})
				if tc.Handshake() != nil {
					return
				}
				be = pgproto3.NewBackend(tc, tc)
				if _, err := be.ReceiveStartupMessage(); err != nil {
					return
				}
				be.Send(&pgproto3.AuthenticationOk{})
				be.Send(&pgproto3.ReadyForQuery{TxStatus: 'I'})
				if be.Flush() != nil {
					return
				}
				for {
					m, err := be.Receive()
					if err != nil {
						return
					}
					if _, ok := m.(*pgproto3.Query); ok {
						be.Send(&pgproto3.EmptyQueryResponse{})
						be.Send(&pgproto3.ReadyForQuery{TxStatus: 'I'})
						_ = be.Flush()
					}
				}
			}()
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

func ping(t *testing.T, db config.Database) error {
	t.Helper()
	s, err := New(context.Background(), db, "pw-secret-123")
	if err != nil {
		return err
	}
	defer s.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return s.Ping(ctx)
}

func TestPrivateCATLS(t *testing.T) {
	dir := t.TempDir()
	ca, cert := makeCerts(t, dir, "localhost")
	port := fakePG(t, cert)
	base := config.Database{Host: "localhost", Port: port, Name: "d", User: "u", ConnectTimeout: 3 * time.Second}

	t.Run("verify-full with private CA ok", func(t *testing.T) {
		db := base
		db.SSLMode, db.SSLRootCert = "verify-full", ca
		if err := ping(t, db); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("verify-ca with private CA ok", func(t *testing.T) {
		db := base
		db.SSLMode, db.SSLRootCert = "verify-ca", ca
		if err := ping(t, db); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("wrong host name refused", func(t *testing.T) {
		// Valid CA, but the certificate is for another name than "localhost".
		ca2, cert2 := makeCerts(t, dir, "db.other.test")
		db := base
		db.Port = fakePG(t, cert2)
		db.SSLMode, db.SSLRootCert = "verify-full", ca2
		err := ping(t, db)
		if err == nil || !strings.Contains(err.Error(), "db.other.test") {
			t.Fatalf("expected host name refusal, got %v", err)
		}
		db.SSLMode = "verify-ca" // same cert, name not checked
		if err := ping(t, db); err != nil {
			t.Fatalf("verify-ca should accept: %v", err)
		}
		if strings.Contains(err.Error(), "pw-secret-123") {
			t.Fatal("password leaked")
		}
		t.Log(err)
	})
	t.Run("private CA not trusted without sslrootcert", func(t *testing.T) {
		db := base
		db.SSLMode = "verify-full"
		if err := ping(t, db); err == nil || !strings.Contains(err.Error(), "unknown authority") {
			t.Fatalf("expected unknown authority, got %v", err)
		}
	})
	t.Run("different CA refused", func(t *testing.T) {
		otherCA, _ := makeCerts(t, dir, "unrelated.test")
		db := base
		db.SSLMode, db.SSLRootCert = "verify-full", otherCA
		err := ping(t, db)
		if err == nil || !strings.Contains(err.Error(), "unknown authority") {
			t.Fatalf("expected unknown authority, got %v", err)
		}
		if strings.Contains(err.Error(), "pw-secret-123") {
			t.Fatal("password leaked")
		}
	})
	t.Run("missing CA file", func(t *testing.T) {
		db := base
		db.SSLMode, db.SSLRootCert = "verify-full", filepath.Join(dir, "nope.pem")
		err := ping(t, db)
		if err == nil || !strings.Contains(err.Error(), "sslrootcert") || !strings.Contains(err.Error(), "cannot be read") {
			t.Fatalf("got %v", err)
		}
	})
	t.Run("CA file without certificate", func(t *testing.T) {
		bad := filepath.Join(dir, "bad.pem")
		if err := os.WriteFile(bad, []byte("not a cert"), 0o600); err != nil {
			t.Fatal(err)
		}
		db := base
		db.SSLMode, db.SSLRootCert = "verify-full", bad
		err := ping(t, db)
		if err == nil || !strings.Contains(err.Error(), "no PEM certificate") {
			t.Fatalf("got %v", err)
		}
	})
	t.Run("default (prefer, no CA) unchanged", func(t *testing.T) {
		db := base
		db.SSLMode = "prefer"
		if err := ping(t, db); err != nil { // prefer does not verify
			t.Fatal(err)
		}
		if got := keywordDSN(db); strings.Contains(got, "sslrootcert") {
			t.Fatalf("dsn changed: %s", got)
		}
	})
}
