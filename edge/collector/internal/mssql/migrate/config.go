package migrate

import (
	"database/sql"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	mssql "github.com/microsoft/go-mssqldb"
	"github.com/microsoft/go-mssqldb/msdsn"
)

// Config describes a SQL Server connection. The password never travels in a
// DSN string handed to the driver: Connector builds the driver configuration
// programmatically, so it cannot leak into driver logs or error messages.
type Config struct {
	Host     string
	Port     uint64 // 0 = default port or SQL Browser lookup when Instance is set
	Instance string
	Database string
	User     string
	Password string
	// Encrypt is "", "true", "false", "disable" or "strict" (driver semantics).
	Encrypt                string
	TrustServerCertificate bool
	AppName                string
}

// ParseDSN parses sqlserver://user:password@host[:port][/instance]?database=NAME
// [&encrypt=...][&TrustServerCertificate=true][&app name=...]. Unknown
// parameters are rejected so a typo cannot silently weaken a connection.
func ParseDSN(dsn string) (Config, error) {
	u, err := url.Parse(dsn)
	if err != nil {
		return Config{}, fmt.Errorf("mssql: parse dsn: not a valid URL")
	}
	if u.Scheme != "sqlserver" {
		return Config{}, fmt.Errorf("mssql: dsn must start with sqlserver://")
	}
	c := Config{Host: u.Hostname(), Instance: strings.Trim(u.Path, "/")}
	if p := u.Port(); p != "" {
		n, err := strconv.ParseUint(p, 10, 16)
		if err != nil {
			return Config{}, fmt.Errorf("mssql: dsn port %q is not a port number", p)
		}
		c.Port = n
	}
	if u.User != nil {
		c.User = u.User.Username()
		c.Password, _ = u.User.Password()
	}
	for k, vs := range u.Query() {
		v := vs[len(vs)-1]
		switch strings.ToLower(k) {
		case "database":
			c.Database = v
		case "encrypt":
			c.Encrypt = v
		case "trustservercertificate":
			b, err := strconv.ParseBool(v)
			if err != nil {
				return Config{}, fmt.Errorf("mssql: dsn TrustServerCertificate %q is not a boolean", v)
			}
			c.TrustServerCertificate = b
		case "app name":
			c.AppName = v
		default:
			return Config{}, fmt.Errorf("mssql: dsn parameter %q is not supported", k)
		}
	}
	if c.Host == "" {
		return Config{}, fmt.Errorf("mssql: dsn has no host")
	}
	return c, nil
}

// WithDatabase returns a copy of c that targets another database.
func (c Config) WithDatabase(name string) Config {
	c.Database = name
	return c
}

// String is a redacted form safe for logs.
func (c Config) String() string {
	var b strings.Builder
	b.WriteString("sqlserver://")
	if c.User != "" {
		b.WriteString(c.User)
		if c.Password != "" {
			b.WriteString(":****")
		}
		b.WriteString("@")
	}
	b.WriteString(c.Host)
	if c.Port != 0 {
		b.WriteString(":" + strconv.FormatUint(c.Port, 10))
	}
	if c.Instance != "" {
		b.WriteString("/" + c.Instance)
	}
	if c.Database != "" {
		b.WriteString("?database=" + url.QueryEscape(c.Database))
	}
	return b.String()
}

// GoString keeps %#v from printing the password.
func (c Config) GoString() string { return "migrate.Config(" + c.String() + ")" }

// Connector builds a go-mssqldb connector without putting the credentials in a DSN string.
func (c Config) Connector() (*mssql.Connector, error) {
	q := url.Values{}
	if c.Database != "" {
		q.Set("database", c.Database)
	}
	if c.Encrypt != "" {
		q.Set("encrypt", c.Encrypt)
	}
	if c.TrustServerCertificate {
		q.Set("TrustServerCertificate", "true")
	}
	if c.AppName != "" {
		q.Set("app name", c.AppName)
	}
	u := url.URL{Scheme: "sqlserver", Host: c.Host, RawQuery: q.Encode()}
	if c.Port != 0 {
		u.Host = c.Host + ":" + strconv.FormatUint(c.Port, 10)
	}
	if c.Instance != "" {
		u.Path = "/" + c.Instance
	}
	cfg, err := msdsn.Parse(u.String())
	if err != nil {
		return nil, fmt.Errorf("mssql: build connection config: %w", err)
	}
	cfg.User = c.User
	cfg.Password = c.Password
	return mssql.NewConnectorConfig(cfg), nil
}

// Open returns a *sql.DB for c. The connection is established lazily.
func (c Config) Open() (*sql.DB, error) {
	conn, err := c.Connector()
	if err != nil {
		return nil, err
	}
	return sql.OpenDB(conn), nil
}
