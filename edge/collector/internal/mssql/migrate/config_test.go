package migrate

import (
	"strings"
	"testing"
)

func TestParseDSNAndRedaction(t *testing.T) {
	const pw = "sentinel-Passw0rd"
	c, err := ParseDSN("sqlserver://sa:" + pw + "@localhost:1433/INST?database=ems&encrypt=disable&TrustServerCertificate=true")
	if err != nil {
		t.Fatal(err)
	}
	if c.Host != "localhost" || c.Port != 1433 || c.Instance != "INST" || c.Database != "ems" ||
		c.User != "sa" || c.Password != pw || c.Encrypt != "disable" || !c.TrustServerCertificate {
		t.Fatalf("unexpected config: %s", c)
	}
	for _, s := range []string{c.String(), c.GoString()} {
		if strings.Contains(s, pw) {
			t.Fatalf("password leaked: %s", s)
		}
	}
	if _, err := c.Connector(); err != nil {
		t.Fatal(err)
	}
	if _, err := ParseDSN("sqlserver://sa:" + pw + "@h?database=x&bogus=1"); err == nil || strings.Contains(err.Error(), pw) {
		t.Fatalf("unknown parameter must be rejected without echoing the dsn: %v", err)
	}
}
