package config

import (
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"strings"
	"time"
)

// CertsDirName is the certificates folder under %ProgramData% (owner answer 118).
const CertsDirName = `QtecEMS\certs`

// CAExpiryWarning is how long before its end date a CA certificate draws a
// "expires soon" warning from validate. It never stops anything.
const CAExpiryWarning = 30 * 24 * time.Hour

// IsLocal reports whether the database is on this PC: every host is
// "localhost", a loopback address or a Unix socket path. A PC name or a LAN
// address of this PC counts as another machine.
func (d Database) IsLocal() bool {
	for _, h := range strings.Split(d.Host, ",") {
		if !isLocalHost(strings.TrimSpace(h)) {
			return false
		}
	}
	return true
}

func isLocalHost(h string) bool {
	if strings.HasPrefix(h, "/") || strings.EqualFold(strings.TrimSuffix(h, "."), "localhost") {
		return true
	}
	ip := net.ParseIP(strings.Trim(h, "[]"))
	return ip != nil && ip.IsLoopback()
}

// TransportProblem says why the collector will not connect to this database:
// a database on another PC needs an encrypted connection with the certificate
// and the server name checked (owner answer 117). It is nil on the same PC.
//
// It is deliberately not part of Load: the collector must still start, read
// meters and buffer (owner answer 124). validate and the storage layer use it.
func (d Database) TransportProblem() error {
	if d.IsLocal() || d.SSLMode == "verify-full" {
		return nil
	}
	here := "If the database is on this PC, set host: localhost"
	if looksLikeThisPC(d.Host) {
		here = `"` + d.Host + `" looks like this PC's own name: if the database is on this PC, set host: localhost`
	}
	return fmt.Errorf(`database.host "%s" is another PC, so database.sslmode must be verify-full (it is "%s"). `+
		"Fix in site.yaml: set sslmode: verify-full, copy the database server's CA certificate to "+
		`C:\ProgramData\%s and name it in database.sslrootcert; database.host must be a name in the server certificate. %s`,
		d.Host, d.SSLMode, CertsDirName, here)
}

// looksLikeThisPC reports whether host is this PC's name, alone or with a
// domain. It only words the message: the rule itself stays strict.
func looksLikeThisPC(host string) bool {
	name, err := os.Hostname()
	if err != nil || name == "" {
		return false
	}
	first, _, _ := strings.Cut(host, ".")
	return strings.EqualFold(host, name) || strings.EqualFold(first, name)
}

// CheckCAFile opens the CA file of database.sslrootcert. err is set when the
// file is missing, unreadable, holds no certificate, or holds no certificate
// that is valid at now. warnings are problems that do not stop the connection.
func CheckCAFile(path string, now time.Time) (warnings []string, err error) {
	b, err := os.ReadFile(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil, fmt.Errorf("database.sslrootcert \"%s\" is missing: %w", path, err)
	case errors.Is(err, fs.ErrPermission):
		return nil, fmt.Errorf("database.sslrootcert \"%s\" cannot be read (the certificates folder is for the service "+
			"account and administrators: run this as Administrator): %w", path, err)
	case err != nil:
		return nil, fmt.Errorf("database.sslrootcert \"%s\" cannot be read: %w", path, err)
	}
	var certs []*x509.Certificate
	for {
		var block *pem.Block
		block, b = pem.Decode(b)
		if block == nil {
			break
		}
		if block.Type != "CERTIFICATE" {
			continue
		}
		c, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("database.sslrootcert \"%s\" holds a damaged certificate: %w", path, err)
		}
		certs = append(certs, c)
	}
	if len(certs) == 0 {
		return nil, fmt.Errorf("database.sslrootcert \"%s\" holds no PEM certificate", path)
	}
	var lastEnd time.Time // latest end date among the certificates valid now
	var bad []string
	for _, c := range certs {
		switch {
		case now.After(c.NotAfter):
			bad = append(bad, fmt.Sprintf("certificate %q expired on %s", c.Subject.CommonName, c.NotAfter.Format(time.DateOnly)))
		case now.Before(c.NotBefore):
			bad = append(bad, fmt.Sprintf("certificate %q is not valid before %s (check the PC clock)", c.Subject.CommonName, c.NotBefore.Format(time.DateOnly)))
		case c.NotAfter.After(lastEnd):
			lastEnd = c.NotAfter
		}
	}
	if lastEnd.IsZero() {
		return nil, fmt.Errorf("database.sslrootcert \"%s\": %s", path, strings.Join(bad, "; "))
	}
	for _, m := range bad {
		warnings = append(warnings, fmt.Sprintf(`database.sslrootcert "%s": %s`, path, m))
	}
	if lastEnd.Sub(now) <= CAExpiryWarning {
		warnings = append(warnings, fmt.Sprintf("database.sslrootcert \"%s\" expires soon, on %s: replace it before then",
			path, lastEnd.Format(time.DateOnly)))
	}
	return warnings, nil
}
