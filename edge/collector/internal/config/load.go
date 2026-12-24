package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	_ "time/tzdata" // timezone validation must not depend on OS zoneinfo (Windows)

	"gopkg.in/yaml.v3"
)

// Defaults applied when a key is omitted.
const (
	DefaultPasswordEnv       = "EMS_DB_PASSWORD"
	DefaultHealthListen      = "127.0.0.1:9108"
	DefaultFast              = 2 * time.Second
	DefaultSlow              = 60 * time.Second
	DefaultSampleInterval    = 60 * time.Second
	DefaultStaleFactor       = 3
	DefaultWatchdogFactor    = 10
	DefaultBatchSize         = 500
	DefaultFlushInterval     = 2 * time.Second
	DefaultRetryInterval     = 10 * time.Second
	DefaultConnectTimeout    = 5 * time.Second
	DefaultTimeout           = 1000 * time.Millisecond
	DefaultRetries           = 2
	DefaultInterRequestDelay = 20 * time.Millisecond
	DefaultMaxSizeMB         = 2048
	// DefaultRS485OfflineProbeInterval is how often a silent meter on an
	// RS-485 line (modbus_rtu, modbus_rtu_over_tcp) is probed when the
	// connection does not set offline_probe_interval (owner answer 94).
	DefaultRS485OfflineProbeInterval = 30 * time.Second
)

func defaultConfig() Config {
	return Config{
		Site: Site{Timezone: "UTC"},
		Database: Database{
			Host:           "localhost",
			Port:           5432,
			PasswordEnv:    DefaultPasswordEnv,
			SSLMode:        "prefer",
			BatchSize:      DefaultBatchSize,
			FlushInterval:  DefaultFlushInterval,
			RetryInterval:  DefaultRetryInterval,
			ConnectTimeout: DefaultConnectTimeout,
		},
		Buffer:       Buffer{Path: "./data/buffer.db", MaxSizeMB: DefaultMaxSizeMB},
		Health:       Health{Listen: DefaultHealthListen},
		Logging:      Logging{Level: "info", MaxSizeMB: 50, MaxBackups: 5},
		Polling:      Polling{Fast: DefaultFast, Slow: DefaultSlow, SampleInterval: DefaultSampleInterval, StaleFactor: DefaultStaleFactor, WatchdogFactor: DefaultWatchdogFactor},
		TemplatesDir: "templates",
	}
}

// rawDefaults finds which optional per-element keys were explicitly present,
// so that an explicit 0 / false is distinguishable from "omitted".
type rawDefaults struct {
	Connections []struct {
		Retries           *int           `yaml:"retries"`
		InterRequestDelay *time.Duration `yaml:"inter_request_delay"`
		OfflineProbe      *time.Duration `yaml:"offline_probe_interval"`
	} `yaml:"connections"`
	Devices []struct {
		Enabled *bool `yaml:"enabled"`
	} `yaml:"devices"`
}

// Load reads, validates and cross-validates the site config at path and
// loads every template its devices reference.
func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("config: %w", err)
	}
	cfg, err := Parse(data, path)
	if err != nil {
		return nil, err
	}
	if err := cfg.loadTemplates(); err != nil {
		return nil, err
	}
	return cfg, nil
}

// Parse decodes and validates site YAML. path is used for error messages and
// as the base for relative paths; it need not exist. Templates are not loaded
// (see Load), so device template references are checked only for syntax.
func Parse(data []byte, path string) (*Config, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	cfg := defaultConfig()
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if err := dec.Decode(&cfg); err != nil {
		if errors.Is(err, io.EOF) {
			return nil, fmt.Errorf("config %s: file is empty", abs)
		}
		msg := err.Error()
		if strings.Contains(msg, "password") {
			msg += " (passwords must never be stored in YAML: use database.password_env or database.password_file)"
		}
		return nil, fmt.Errorf("config %s: %s", abs, msg)
	}
	var raw rawDefaults
	_ = yaml.Unmarshal(data, &raw) // already decoded once, cannot fail structurally

	for i := range cfg.Connections {
		c := &cfg.Connections[i]
		if i < len(raw.Connections) {
			if raw.Connections[i].Retries == nil {
				c.Retries = DefaultRetries
			}
			if raw.Connections[i].InterRequestDelay == nil {
				c.InterRequestDelay = DefaultInterRequestDelay
			}
		}
		if i < len(raw.Connections) && raw.Connections[i].OfflineProbe == nil &&
			(c.Type == TypeModbusRTU || c.Type == TypeModbusRTUOverTCP) {
			c.OfflineProbeInterval = DefaultRS485OfflineProbeInterval
		}
		if c.Timeout == 0 {
			c.Timeout = DefaultTimeout
		}
		if c.Type == TypeModbusTCP && c.Port == 0 {
			c.Port = 502
		}
	}
	for i := range cfg.Devices {
		d := &cfg.Devices[i]
		if i < len(raw.Devices) && raw.Devices[i].Enabled == nil {
			d.Enabled = true
		}
		if d.Name == "" {
			d.Name = d.ID
		}
	}

	cfg.Path = abs
	cfg.Dir = filepath.Dir(abs)
	cfg.resolvePaths()
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	return &cfg, nil
}

func (c *Config) resolvePaths() {
	c.Buffer.Path = c.resolve(c.Buffer.Path)
	c.TemplatesDir = c.resolve(c.TemplatesDir)
	c.Logging.File = c.resolve(c.Logging.File)
	c.Database.PasswordFile = c.resolve(c.Database.PasswordFile)
	c.Database.SSLRootCert = c.resolve(c.Database.SSLRootCert)
}

func (c *Config) resolve(p string) string {
	if p == "" || filepath.IsAbs(p) {
		return p
	}
	return filepath.Clean(filepath.Join(c.Dir, p))
}

var templateNameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]*$`)

// loadTemplates loads each distinct template referenced by a device from
// TemplatesDir/<name>.yaml and checks that device references resolve.
func (c *Config) loadTemplates() error {
	ve := &ValidationError{File: c.Path}
	c.Templates = map[string]*Template{}
	failed := map[string]bool{} // a template that does not load is reported once, not once per meter
	for i, d := range c.Devices {
		if _, ok := c.Templates[d.Template]; ok || failed[d.Template] || !templateNameRE.MatchString(d.Template) {
			continue
		}
		p := filepath.Join(c.TemplatesDir, d.Template+".yaml")
		t, err := LoadTemplate(p)
		if err != nil {
			failed[d.Template] = true
			ve.add(fmt.Sprintf("devices[%d].template", i), "device %q: cannot load template %q: %v", d.ID, d.Template, err)
			continue
		}
		if t.Template != d.Template {
			ve.add(fmt.Sprintf("devices[%d].template", i), "device %q: file %s declares template %q, expected %q", d.ID, p, t.Template, d.Template)
			continue
		}
		c.Templates[d.Template] = t
		for _, w := range t.Warnings {
			c.warn("template "+t.Template, "%s", w)
		}
	}
	return ve.err()
}

// LoadTemplate reads and validates a single template file.
func LoadTemplate(path string) (*Template, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("template: %w", err)
	}
	return ParseTemplate(data, path)
}

// ParseTemplate decodes and validates template YAML; path is used in errors.
func ParseTemplate(data []byte, path string) (*Template, error) {
	var t Template
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if err := dec.Decode(&t); err != nil {
		if errors.Is(err, io.EOF) {
			return nil, fmt.Errorf("template %s: file is empty", path)
		}
		return nil, fmt.Errorf("template %s: %v", path, err)
	}
	t.Path = path
	if t.Addressing == "" {
		t.Addressing = OneBased
	}
	if t.WordOrder == "" {
		t.WordOrder = "big_endian"
	}
	if t.MaxBlock == 0 {
		t.MaxBlock = MaxBlockRegisters
	}
	// An explicit scale: 0 cannot be told from an omitted one after decoding.
	var raw struct {
		Tags []struct {
			Scale *float64 `yaml:"scale"`
		} `yaml:"tags"`
	}
	_ = yaml.Unmarshal(data, &raw) // already decoded once, cannot fail structurally
	for i := range t.Tags {
		if i < len(raw.Tags) && raw.Tags[i].Scale != nil && *raw.Tags[i].Scale == 0 && t.Tags[i].Counter {
			t.Warnings = append(t.Warnings, fmt.Sprintf("tags[%d].scale: tag %q: scale 0 is read as 1", i, t.Tags[i].Key))
		}
		if t.Tags[i].Scale == 0 {
			t.Tags[i].Scale = 1
		}
	}
	t.defaultIdentity()
	if err := t.validate(); err != nil {
		return nil, err
	}
	return &t, nil
}

func hostPort(host string, port int) string {
	return net.JoinHostPort(host, strconv.Itoa(port))
}
