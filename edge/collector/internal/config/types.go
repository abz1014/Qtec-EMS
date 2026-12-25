// Package config loads and validates the collector site configuration
// (site.yaml) and the device templates it references.
//
// Decoding is strict: unknown keys are rejected, which is how a stray
// "password:" key under "database" is refused. Secrets are never stored in the
// configuration; see Database.Password.
package config

import (
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// Connection types.
const (
	// TypeModbusTCP is Modbus over TCP.
	TypeModbusTCP = "modbus_tcp"
	// TypeModbusRTU is serial Modbus RTU.
	TypeModbusRTU = "modbus_rtu"
	// TypeModbusRTUOverTCP is Modbus RTU framing tunnelled over TCP.
	TypeModbusRTUOverTCP = "modbus_rtu_over_tcp"
)

// UnitIDDirectTCP is the unit ID allowed only on modbus_tcp (direct-Ethernet meters).
const UnitIDDirectTCP = 255

// Config is the validated site configuration plus its loaded templates.
type Config struct {
	Site         Site         `yaml:"site"`
	Database     Database     `yaml:"database"`
	Buffer       Buffer       `yaml:"buffer"`
	Health       Health       `yaml:"health"`
	Logging      Logging      `yaml:"logging"`
	Polling      Polling      `yaml:"polling"`
	TemplatesDir string       `yaml:"templates_dir"`
	Connections  []Connection `yaml:"connections"`
	Devices      []Device     `yaml:"devices"`

	// Path is the absolute path of the file the config was loaded from.
	Path string `yaml:"-"`
	// Dir is the directory containing Path; relative paths resolve against it.
	Dir string `yaml:"-"`
	// Warnings are settings that are legal but probably wrong. They never stop
	// the collector; callers print or log them.
	Warnings []string `yaml:"-"`
	// Templates holds the templates referenced by devices, keyed by template name.
	Templates map[string]*Template `yaml:"-"`
}

// Site identifies the installation.
type Site struct {
	ID       string `yaml:"id"`
	Name     string `yaml:"name"`
	Timezone string `yaml:"timezone"`
}

// Database holds Postgres connection settings. It deliberately has no
// password field; the password comes from PasswordEnv or PasswordFile.
type Database struct {
	// Engine selects the storage backend: "postgres" (default, also when empty).
	Engine       string `yaml:"engine"`
	Host         string `yaml:"host"`
	Port         int    `yaml:"port"`
	Name         string `yaml:"name"`
	User         string `yaml:"user"`
	PasswordEnv  string `yaml:"password_env"`
	PasswordFile string `yaml:"password_file"`
	SSLMode      string `yaml:"sslmode"`
	// SSLRootCert is an optional path to a PEM file with the CA that signed
	// the database server certificate (for a private CA). Only valid with
	// sslmode verify-ca or verify-full. Empty = the system trust store.
	SSLRootCert    string        `yaml:"sslrootcert"`
	BatchSize      int           `yaml:"batch_size"`
	FlushInterval  time.Duration `yaml:"flush_interval"`
	RetryInterval  time.Duration `yaml:"retry_interval"`
	ConnectTimeout time.Duration `yaml:"connect_timeout"`
}

// Buffer configures the local SQLite outage buffer.
type Buffer struct {
	Path      string `yaml:"path"`
	MaxSizeMB int    `yaml:"max_size_mb"`
}

// Health configures the loopback-only health/metrics server.
type Health struct {
	Listen string `yaml:"listen"`
}

// Logging configures log output.
type Logging struct {
	Level      string `yaml:"level"`
	File       string `yaml:"file"`
	MaxSizeMB  int    `yaml:"max_size_mb"`
	MaxBackups int    `yaml:"max_backups"`
}

// Polling configures the poll cadence.
type Polling struct {
	Fast           time.Duration `yaml:"fast"`
	Slow           time.Duration `yaml:"slow"`
	SampleInterval time.Duration `yaml:"sample_interval"`
	StaleFactor    int           `yaml:"stale_factor"`
	// WatchdogFactor: the stall watchdog fires when the poll scheduler heartbeat
	// is older than WatchdogFactor x Fast for 30 s. 0 disables it.
	WatchdogFactor int `yaml:"watchdog_factor"`
}

// Connection is one Modbus transport endpoint shared by one or more devices.
type Connection struct {
	ID   string `yaml:"id"`
	Type string `yaml:"type"`

	// TCP fields.
	Host string `yaml:"host"`
	Port int    `yaml:"port"`

	Timeout           time.Duration `yaml:"timeout"`
	Retries           int           `yaml:"retries"`
	InterRequestDelay time.Duration `yaml:"inter_request_delay"`
	// OfflineProbeInterval is how often a silent device on this connection is
	// probed. Omitted = 30 s on modbus_rtu and modbus_rtu_over_tcp (an
	// RS-485 line) and every polling.fast cycle on modbus_tcp (owner answer
	// 94). An explicit 0 means every polling.fast cycle; values below
	// polling.fast behave like 0. A value above 5 minutes draws a warning.
	OfflineProbeInterval time.Duration `yaml:"offline_probe_interval"`

	// Serial fields (modbus_rtu only). parity is none, even or odd.
	SerialPort string `yaml:"serial_port"`
	Baud       int    `yaml:"baud"`
	DataBits   int    `yaml:"data_bits"`
	Parity     string `yaml:"parity"`
	StopBits   int    `yaml:"stop_bits"`
}

// Address returns host:port for TCP connections.
func (c Connection) Address() string {
	return hostPort(c.Host, c.Port)
}

// Device is one meter on a connection.
type Device struct {
	ID         string            `yaml:"id"`
	Name       string            `yaml:"name"`
	Connection string            `yaml:"connection"`
	UnitID     int               `yaml:"unit_id"`
	Template   string            `yaml:"template"`
	Enabled    bool              `yaml:"enabled"`
	Meta       map[string]string `yaml:"meta"`
}

// Addressing says how template register numbers map to wire addresses.
type Addressing string

// Addressing modes.
const (
	// OneBased register numbers start at 1 (wire address = register - 1).
	OneBased Addressing = "one_based"
	// ZeroBased register numbers equal wire addresses.
	ZeroBased Addressing = "zero_based"
)

// Rate is a block's polling class.
type Rate string

// Poll rates.
const (
	RateFast Rate = "fast"
	RateSlow Rate = "slow"
)

// MaxBlockRegisters is the Modbus protocol limit for a read request.
const MaxBlockRegisters = 125

// Template describes a meter model's register map.
type Template struct {
	Template   string          `yaml:"template"`
	Vendor     string          `yaml:"vendor"`
	Model      string          `yaml:"model"`
	Addressing Addressing      `yaml:"addressing"`
	WordOrder  model.WordOrder `yaml:"word_order"`
	MaxBlock   int             `yaml:"max_block"`
	Blocks     []Block         `yaml:"blocks"`
	Tags       []Tag           `yaml:"tags"`
	Identity   []IdentityTag   `yaml:"identity"` // read once by the commissioning report only

	// Path is the file the template was loaded from.
	Path string `yaml:"-"`
	// Warnings are settings that are legal but probably wrong; Load adds them to Config.Warnings.
	Warnings []string `yaml:"-"`
}

// Block is a contiguous register range read in one request.
type Block struct {
	Name     string `yaml:"name"`
	Function int    `yaml:"function"`
	Start    int    `yaml:"start"`
	Count    int    `yaml:"count"`
	Rate     Rate   `yaml:"rate"`
}

// Tag is one measured value.
type Tag struct {
	Key     string         `yaml:"key"`
	Block   string         `yaml:"block"`
	Addr    int            `yaml:"addr"`
	Type    model.DataType `yaml:"type"`
	Unit    string         `yaml:"unit"`
	Scale   float64        `yaml:"scale"`
	Min     *float64       `yaml:"min"`
	Max     *float64       `yaml:"max"`
	Counter bool           `yaml:"counter"`
	// RolloverBits is the counter register width (16, 32 or 64) after which
	// the meter wraps to zero; nil when unset. Counter tags only.
	RolloverBits *int   `yaml:"rollover_bits"`
	Verify       bool   `yaml:"verify"`
	LeadTag      string `yaml:"lead_tag"`
	Note         string `yaml:"note"`
}

// Words returns the number of registers the tag occupies.
func (t Tag) Words() int { return t.Type.Words() }

// Block returns the named block, or nil.
func (t *Template) Block(name string) *Block {
	for i := range t.Blocks {
		if t.Blocks[i].Name == name {
			return &t.Blocks[i]
		}
	}
	return nil
}

// Connection returns the connection with the given ID, or nil.
func (c *Config) Connection(id string) *Connection {
	for i := range c.Connections {
		if c.Connections[i].ID == id {
			return &c.Connections[i]
		}
	}
	return nil
}

// Template returns the loaded template with the given name, or nil.
func (c *Config) Template(name string) *Template { return c.Templates[name] }
